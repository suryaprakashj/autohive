import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { docxText, safeName, saveAttachment } from '../src/main/attachments';
import { defaultBees } from '../src/main/bees';
import type { Store } from '../src/main/db';
import { Hive } from '../src/main/hive';
import type { BeeRunOptions, BeeRunResult, BeeRunner } from '../src/main/runner';
import { SettingsStore } from '../src/main/settings';
import { normalizeProject } from '../src/shared/types';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** A minimal .zip writer (deflate), enough to make a Word document for the test. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = Buffer.from(text);
    const data = deflateRawSync(raw);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

describe('attachments', () => {
  it('reads the text out of a Word document', () => {
    const docx = zip({
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Crew budget &amp; trade area</w:t></w:r></w:p><w:p><w:r><w:t>Export</w:t><w:tab/><w:t>PDF</w:t></w:r></w:p></w:body></w:document>'
    });
    expect(docxText(docx)).toBe('Crew budget & trade area\nExport\tPDF');
    const dir = tmp('att-');
    const a = saveAttachment(dir, 'Spec v2.docx', docx, 'you');
    expect(a.kind).toBe('office');
    expect(fs.readFileSync(path.join(dir, a.textFile!), 'utf8')).toContain('Crew budget & trade area');
  });

  it('keeps file names safe and unique', () => {
    const dir = tmp('att-');
    fs.writeFileSync(path.join(dir, 'shot.png'), 'x');
    expect(safeName(dir, 'shot.png')).toBe('shot (2).png');
    expect(safeName(dir, '..\\..\\evil:name?.txt')).toBe('evil_name_.txt');
  });

  it('brings work item files along and tells the bees where the files are', async () => {
    const prompts: string[] = [];
    const runner: BeeRunner = {
      async run(o: BeeRunOptions): Promise<BeeRunResult> {
        prompts.push(o.prompt);
        return { text: 'ok\nAUTOHIVE_RESULT {"status": "question", "summary": "q", "question": "Which export?"}', isError: false, costUsd: 0, timedOut: false, stopped: false };
      }
    };
    const fetchFn = async (url: string) => {
      const u = new URL(url);
      const json = (b: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
      if (u.pathname.endsWith('/_apis/projectCollections')) return json({ value: [{ name: 'Contoso.Fleet5' }] });
      if (u.pathname.endsWith('/_apis/wit/workitems/225799') && u.searchParams.get('$expand') === 'relations')
        return json({
          relations: [{ rel: 'AttachedFile', url: 'https://tfs.example.com/tfs/Contoso.Fleet5/_apis/wit/attachments/aaa', attributes: { name: 'error.png' } }],
          fields: { 'Microsoft.VSTS.TCM.ReproSteps': '<div><img src="https://tfs.example.com/tfs/Contoso.Fleet5/_apis/wit/attachments/bbb?fileName=grid.png"></div>' }
        });
      if (u.pathname.endsWith('/_apis/wit/workitems'))
        return json({ value: [{ id: 225799, fields: { 'System.Title': 'Excel and PDF issue', 'System.WorkItemType': 'Bug', 'System.State': 'Active' } }] });
      if (u.pathname.includes('/_apis/wit/attachments/')) return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer };
      return json({ value: [] });
    };
    const hive = new Hive({
      settings: new SettingsStore(tmp('prof-'), tmp('exe-')),
      runner,
      fetch: fetchFn,
      secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
      onChange: () => undefined,
      onMoveProgress: () => undefined,
      version: 'test'
    });
    await hive.setupDataFolder(path.join(tmp('data-'), 'Hive'), 'profile');
    hive.queen.stopTimer();
    const store = (hive as unknown as { store: Store }).store;
    for (const b of defaultBees()) store.saveBee(b);
    await hive.azureConnect('https://tfs.example.com/tfs/Contoso.Fleet5', 'windows');
    const folder = tmp('ws-');
    fs.mkdirSync(path.join(folder, '$tf'));
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, azureCollection: 'https://tfs.example.com/tfs/Contoso.Fleet5', azureProject: 'FLEET5.Core', pickUpMode: 'manual' }));

    const id = await hive.newCell('voyage', '', '', 225799);
    let cell = store.cell(id)!;
    expect(cell.title).toBe('Excel and PDF issue');
    expect(cell.attachments!.map((a) => [a.name, a.from])).toEqual([
      ['error.png', 'work item'],
      ['grid.png', 'work item']
    ]);

    await hive.addAttachments(id, [{ name: 'notes.md', data: Buffer.from('# Use the grid columns') }], 'you');
    cell = store.cell(id)!;
    expect(cell.attachments!.map((a) => a.file)).toEqual(['error.png', 'grid.png', 'notes.md']);
    const notes = hive.attachmentPath(id, 'notes.md');
    expect(fs.readFileSync(notes, 'utf8')).toBe('# Use the grid columns');
    expect(() => hive.attachmentPath(id, '../../autohive.db')).toThrow();

    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    await hive.queen.tick();
    for (let i = 0; i < 50 && store.cell(id)!.status !== 'question'; i++) await new Promise((r) => setTimeout(r, 20));
    expect(prompts[0]).toContain('Files attached to this task');
    expect(prompts[0]).toContain(notes);

    hive.removeAttachment(id, 'grid.png');
    expect(store.cell(id)!.attachments!.map((a) => a.file)).toEqual(['error.png', 'notes.md']);
    hive.shutdown();
  });
});
