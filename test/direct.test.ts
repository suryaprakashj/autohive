import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { defaultBees } from '../src/main/bees';
import { Hive } from '../src/main/hive';
import { SettingsStore } from '../src/main/settings';
import type { BeeRunOptions, BeeRunResult, BeeRunner } from '../src/main/runner';
import { normalizeProject } from '../src/shared/types';
import type { Store } from '../src/main/db';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};

/** A pretend Claude Code whose Coder changes Profile.cs, adds a file and deletes one, in its working folder. */
class EditingRunner implements BeeRunner {
  prompts: string[] = [];
  async run(o: BeeRunOptions): Promise<BeeRunResult> {
    this.prompts.push(o.prompt);
    const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
    if (bee === 'Coder') {
      const f = path.join(o.cwd, 'src', 'Profile.cs');
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('return name;', 'return name.Trim();'));
      write(path.join(o.cwd, 'src', 'ProfileValidator.cs'), 'class ProfileValidator {}\n');
      fs.rmSync(path.join(o.cwd, 'src', 'Old.cs'));
      write(path.join(o.cwd, 'src', 'bin', 'Debug', 'out.dll'), 'binary'); // build output: never counted
    }
    return { text: `${bee} done\nAUTOHIVE_RESULT {"status": "done", "summary": "${bee} done"}`, isError: false, costUsd: 0, timedOut: false, stopped: false };
  }
}

let hive: Hive;
let runner: EditingRunner;
let folder: string;
let store: Store;

async function settle() {
  for (let i = 0; i < 300; i++) {
    await hive.queen.tick();
    await new Promise((r) => setTimeout(r, 15));
    if (hive.queen.runningCount === 0 && store.cells(['running']).length === 0 && !store.cells(['queued']).some((c) => !c.note?.startsWith('Waiting') && !c.note?.startsWith('Plan ready'))) return;
  }
}

beforeEach(async () => {
  // A TFVC local workspace: a $tf folder at the workspace root, no git.
  const ws = tmp('ws-');
  fs.mkdirSync(path.join(ws, '$tf'));
  folder = path.join(ws, 'Contoso.Fleet.Voyage', 'DEV_Feature_Office');
  write(path.join(folder, 'src', 'Profile.cs'), 'class Profile {\n  string Name(string name) {\n    return name;\n  }\n}\n');
  write(path.join(folder, 'src', 'Old.cs'), 'class Old {}\n');
  write(path.join(folder, 'Office.sln'), '');
  runner = new EditingRunner();
  hive = new Hive({
    settings: new SettingsStore(tmp('prof-'), tmp('exe-')),
    runner,
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
    onChange: () => undefined,
    onMoveProgress: () => undefined,
    version: 'test'
  });
  await hive.setupDataFolder(path.join(tmp('data-'), 'Hive'), 'profile');
  hive.queen.stopTimer();
  store = (hive as unknown as { store: Store }).store;
  for (const b of defaultBees()) store.saveBee(b);
});

describe('TFVC folder, bees working directly in it', () => {
  it('recognises the workspace and works in the folder itself', async () => {
    const info = await hive.inspectFolder(folder);
    expect(info.vcs).toBe('tfvc');
    expect(info.profile.kinds).toEqual(['.NET']);
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual', workMode: 'separate' }));
    const p = store.projects()[0];
    expect(p.vcs).toBe('tfvc');
    expect(p.workMode).toBe('direct'); // TFVC cannot get a branch: always direct

    // The developer had an unfinished edit before the bees started: it stays out of the bees' changes.
    fs.appendFileSync(path.join(folder, 'src', 'Old.cs'), '// mine\n');
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    await hive.newCell('voyage', 'Trim profile names', 'Names keep spaces.', null);
    await settle();

    const cell = store.cells()[0];
    expect(cell.status).toBe('honey');
    expect(cell.worktree).toBe(folder);
    expect(cell.note).toContain('3 files changed in your folder');
    expect(cell.note).toContain('check them in from Visual Studio');
    expect(fs.existsSync(path.join(folder, '.git'))).toBe(false); // nothing added to the workspace
    // Later bees get the changes as a diff, since there is no git here.
    expect(runner.prompts.find((x) => x.includes('AutoHive: Reviewer'))).toContain('All changes so far (diff)');

    const changes = (await hive.cellChanges(cell.id)).files;
    expect(changes.map((c) => [c.path, c.status, c.additions, c.deletions])).toEqual([
      ['src/Old.cs', 'deleted', 0, 2],
      ['src/Profile.cs', 'modified', 1, 1],
      ['src/ProfileValidator.cs', 'added', 1, 0]
    ]);

    const d = await hive.fileDiff(cell.id, 'src/Profile.cs');
    expect(d.before).toContain('return name;');
    expect(d.after).toContain('return name.Trim();');

    // Undo two of the three files.
    await hive.undoFiles(cell.id, ['src/Old.cs', 'src/ProfileValidator.cs']);
    expect(fs.readFileSync(path.join(folder, 'src', 'Old.cs'), 'utf8')).toBe('class Old {}\n// mine\n'); // back, with the developer's own edit
    expect(fs.existsSync(path.join(folder, 'src', 'ProfileValidator.cs'))).toBe(false);
    expect((await hive.cellChanges(cell.id)).files.map((c) => c.path)).toEqual(['src/Profile.cs']);

    // Marking it done never deletes the developer's folder.
    await hive.queen.markMerged(cell.id);
    expect(fs.existsSync(path.join(folder, 'src', 'Profile.cs'))).toBe(true);
  });

  it('a finished task keeps showing only its own changes after later tasks', async () => {
    // A Coder that adds one file per task, named after the task.
    const perTask: BeeRunner = {
      async run(o: BeeRunOptions): Promise<BeeRunResult> {
        const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
        const title = /\(Task\): (.*)/.exec(o.prompt)![1].trim();
        if (bee === 'Coder') write(path.join(o.cwd, 'src', `${title}.cs`), `// ${title}\n`);
        return { text: `ok\nAUTOHIVE_RESULT {"status": "done", "summary": "ok"}`, isError: false, costUsd: 0, timedOut: false, stopped: false };
      }
    };
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = perTask;
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });

    await hive.newCell('voyage', 'TaskA', 'x', null);
    await settle();
    const a = store.cells()[0];
    expect((await hive.cellChanges(a.id)).files.map((f) => f.path)).toEqual(['src/TaskA.cs']);
    expect((await hive.cellChanges(a.id)).canUndo).toBe(true); // open: can undo
    await hive.queen.markMerged(a.id); // the developer checks it in (changes stay in the folder)
    expect(store.cell(a.id)!.endRef).toBeTruthy();

    await hive.newCell('voyage', 'TaskB', 'y', null);
    await settle();
    const b = store.cells().find((c) => c.title === 'TaskB')!;
    expect((await hive.cellChanges(b.id)).files.map((f) => f.path)).toEqual(['src/TaskB.cs']);
    const aNow = await hive.cellChanges(a.id);
    expect(aNow.files.map((f) => f.path)).toEqual(['src/TaskA.cs']); // not TaskB's file
    expect(aNow.canUndo).toBe(false);
    expect((await hive.fileDiff(a.id, 'src/TaskA.cs')).after).toBe('// TaskA\n');
    await expect(hive.undoFiles(a.id, ['src/TaskA.cs'])).rejects.toThrow(/finished/);

    // Tasks from older versions (no end snapshot) end where the next task started.
    const old = store.cell(a.id)!;
    old.endRef = undefined;
    store.saveCell(old);
    expect((await hive.cellChanges(a.id)).files.map((f) => f.path)).toEqual(['src/TaskA.cs']);
  });

  it('runs one task at a time in the same folder', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false, maxParallel: 3 });
    await hive.newCell('voyage', 'First', 'x', null);
    await hive.newCell('voyage', 'Second', 'y', null);
    await settle();
    const [a, b] = store.cells();
    expect(a.status).toBe('honey');
    expect(b.status).toBe('queued');
    expect(b.note).toContain('in use by First');
    // Get latest now sets the open task's changes aside and puts them back afterwards.
    expect((await hive.syncProject('voyage')).message).toMatch(/the bees' changes are back \(3 files\)/);
    await hive.queen.markMerged(a.id);
    await settle();
    expect(store.cell(b.id)!.status).not.toBe('queued');
  });
});

describe('plan ahead while the folder is busy', () => {
  /** A pretend Claude Code: every Coder adds one file named after its task. Records which bee ran for which task. */
  class PerTask implements BeeRunner {
    log: string[] = [];
    async run(o: BeeRunOptions): Promise<BeeRunResult> {
      const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
      const title = /\(Task\): (.*)/.exec(o.prompt)![1].trim();
      this.log.push(`${title}:${bee}`);
      if (bee === 'Coder') write(path.join(o.cwd, 'src', `${title}.cs`), `// ${title}\n`);
      return { text: `ok\nAUTOHIVE_RESULT {"status": "done", "summary": "ok"}`, isError: false, costUsd: 0, timedOut: false, stopped: false };
    }
  }

  it('reads and plans the next task, codes it only when the folder is free, and keeps changes apart', async () => {
    const r = new PerTask();
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = r;
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    expect(store.projects()[0].planAhead).toBe(true); // on by default
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false, maxParallel: 3 });

    await hive.newCell('voyage', 'TaskA', 'x', null);
    await settle();
    const a = store.cells()[0];
    expect(a.status).toBe('honey'); // A owns the folder until it is marked done

    await hive.newCell('voyage', 'TaskB', 'y', null);
    await hive.newCell('voyage', 'TaskC', 'z', null);
    await settle();
    const b = store.cells().find((c) => c.title === 'TaskB')!;
    const c = store.cells().find((c) => c.title === 'TaskC')!;
    // B ran its reading bees, then stopped before the Coder.
    expect(r.log.filter((x) => x.startsWith('TaskB'))).toEqual(['TaskB:Triage', 'TaskB:Planner']);
    expect(b.status).toBe('queued');
    expect(b.baseRef).toBeFalsy();
    expect(b.note).toMatch(/^Plan ready\. Coding starts when the project folder is free \(in use by TaskA\)/);
    // Only one task plans ahead; C waits.
    expect(r.log.some((x) => x.startsWith('TaskC'))).toBe(false);
    expect(c.note).toContain('Another task is already planning ahead');
    expect(fs.existsSync(path.join(folder, 'src', 'TaskB.cs'))).toBe(false); // nothing written yet

    // The developer checks A in: B takes the folder, codes, and shows only its own file.
    await hive.queen.markMerged(a.id);
    await settle();
    const bNow = store.cell(b.id)!;
    expect(bNow.status).toBe('honey');
    expect(r.log.filter((x) => x === 'TaskB:Triage')).toHaveLength(1); // the plan was not redone
    expect((await hive.cellChanges(b.id)).files.map((f) => f.path)).toEqual(['src/TaskB.cs']);
    // Now C plans ahead behind B.
    expect(store.cell(c.id)!.note).toMatch(/^Plan ready.*in use by TaskB/);
  });

  it('in Manual, the task that owns the folder carries on while the next one waits for your OK on its plan (no deadlock)', async () => {
    const r = new PerTask();
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = r;
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'manual', paused: false, maxParallel: 3 });
    await hive.newCell('voyage', 'TaskA', 'x', null);
    const okA = async (bee: string) => {
      await settle();
      const a = store.cells().find((c) => c.title === 'TaskA')!;
      expect(a.status).toBe('approval');
      expect(r.log.at(-1)).toBe(`TaskA:${bee}`);
      await hive.queen.approve(a.id, '');
    };
    await okA('Triage');
    await okA('Planner');
    await settle();
    // A owns the folder now (the Coder ran); B plans ahead and waits for your OK after Triage.
    await hive.newCell('voyage', 'TaskB', 'y', null);
    await settle();
    const b = store.cells().find((c) => c.title === 'TaskB')!;
    expect(b.status).toBe('approval');
    const a = store.cells().find((c) => c.title === 'TaskA')!;
    expect(a.baseRef).toBeTruthy();
    await hive.queen.approve(a.id, ''); // after the Coder
    await settle();
    expect(r.log).toContain('TaskA:Tester');
    expect(store.cell(a.id)!.note ?? '').not.toMatch(/ahead in line/);
  });

  it('in Semi-auto, the plan made ahead is approved as usual and coding still waits', async () => {
    const r = new PerTask();
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = r;
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false, maxParallel: 3 });
    await hive.newCell('voyage', 'TaskA', 'x', null);
    await settle();
    const a = store.cells()[0];
    store.setConfig({ ...store.getConfig(), mode: 'semi', gates: { plan: true, push: true } });
    await hive.newCell('voyage', 'TaskB', 'y', null);
    await settle();
    let b = store.cells().find((c) => c.title === 'TaskB')!;
    expect(b.status).toBe('approval');
    await hive.queen.approve(b.id, '');
    await settle();
    b = store.cell(b.id)!;
    expect(b.status).toBe('queued');
    expect(b.note).toMatch(/^Plan ready/);
    expect(r.log.includes('TaskB:Coder')).toBe(false);
    await hive.queen.markMerged(a.id);
    await settle();
    expect(r.log.includes('TaskB:Coder')).toBe(true);
    expect((await hive.cellChanges(b.id)).files.map((f) => f.path)).toEqual(['src/TaskB.cs']);
  });

  it('with plan ahead off, the next task waits untouched', async () => {
    const r = new PerTask();
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = r;
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual', planAhead: false }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false, maxParallel: 3 });
    await hive.newCell('voyage', 'TaskA', 'x', null);
    await settle();
    await hive.newCell('voyage', 'TaskB', 'y', null);
    await settle();
    expect(r.log.some((x) => x.startsWith('TaskB'))).toBe(false);
    expect(store.cells().find((c) => c.title === 'TaskB')!.note).toBe('Waiting: the project folder is in use by TaskA.');
  });

  it('two new tasks at once: one goes first, the other plans ahead once the folder is taken', async () => {
    const r = new PerTask();
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = r;
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false, maxParallel: 3 });
    await hive.newCell('voyage', 'TaskA', 'x', null);
    await hive.newCell('voyage', 'TaskB', 'y', null);
    await settle();
    const [a, b] = store.cells();
    expect(a.status).toBe('honey');
    expect(b.status).toBe('queued');
    expect(b.note).toMatch(/^Plan ready/);
    expect((await hive.cellChanges(a.id)).files.map((f) => f.path)).toEqual(['src/TaskA.cs']);
  });
});

describe('Get latest while a task is open', () => {
  const profile = () => path.join(folder, 'src', 'Profile.cs');
  async function openTask(team: () => void) {
    (hive as unknown as { d: { sync: unknown } }).d.sync = async () => {
      team();
      return { ok: true, message: 'Got latest from TFS (2 files).' };
    };
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual', syncBeforeTask: false }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    await hive.newCell('voyage', 'Trim profile names', 'x', null);
    await settle();
    const cell = store.cells()[0];
    expect(cell.status).toBe('honey');
    expect(hive.syncInfo('voyage').openTask?.id).toBe(cell.id);
    return cell;
  }

  it("combines the team's changes with the bees' and keeps them apart", async () => {
    const cell = await openTask(() => {
      fs.writeFileSync(profile(), fs.readFileSync(profile(), 'utf8').replace('class Profile {', 'public class Profile {'));
      write(path.join(folder, 'src', 'Team.cs'), 'class Team {}\n');
    });
    const r = await hive.syncProject('voyage');
    expect(r.ok).toBe(true);
    expect(r.conflicts).toBe(0);
    expect(r.message).toContain('1 file combined with your team');
    const text = fs.readFileSync(profile(), 'utf8');
    expect(text).toContain('public class Profile {');
    expect(text).toContain('return name.Trim();');
    expect(fs.existsSync(path.join(folder, 'src', 'Team.cs'))).toBe(true);
    expect(fs.existsSync(path.join(folder, 'src', 'ProfileValidator.cs'))).toBe(true);
    // The bees' changes still show alone: the team's file and line are not theirs.
    const files = (await hive.cellChanges(cell.id)).files;
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['src/Old.cs', 'deleted', 0, 1],
      ['src/Profile.cs', 'modified', 1, 1],
      ['src/ProfileValidator.cs', 'added', 1, 0]
    ]);
    // Undo still puts back the team's version, not the old one.
    await hive.undoFiles(cell.id, ['src/Profile.cs']);
    expect(fs.readFileSync(profile(), 'utf8')).toContain('public class Profile {');
    expect(fs.readFileSync(profile(), 'utf8')).toContain('return name;');
  });

  it('asks when both changed the same lines, and merges the chosen sides', async () => {
    const cell = await openTask(() => {
      fs.writeFileSync(profile(), fs.readFileSync(profile(), 'utf8').replace('class Profile {', 'public class Profile {').replace('return name;', 'return name.ToUpper();'));
      fs.writeFileSync(path.join(folder, 'src', 'Old.cs'), 'class Old { int x; }\n');
    });
    const r = await hive.syncProject('voyage');
    expect(r.conflicts).toBe(2);
    let c = store.cell(cell.id)!;
    expect(c.conflicts).toEqual([
      { path: 'src/Old.cs', kind: 'deletedByBees' },
      { path: 'src/Profile.cs', kind: 'both' }
    ]);
    expect(fs.readFileSync(profile(), 'utf8')).toContain('ToUpper'); // the team's version until you choose
    await expect(hive.queen.markMerged(cell.id)).rejects.toThrow(/conflict/);
    await expect(hive.syncProject('voyage')).resolves.toMatchObject({ ok: false });

    const d = await hive.conflictDetail(cell.id, 'src/Profile.cs');
    const blocks = d.segments.filter((x) => x.kind === 'conflict');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ team: '    return name.ToUpper();\n', bees: '    return name.Trim();\n' });
    expect(d.segments.map((x) => (x.kind === 'same' ? x.text : '')).join('')).toContain('public class Profile {'); // the team's other change is kept
    await hive.resolveConflict(cell.id, 'src/Profile.cs', { choices: ['bees'] });
    const text = fs.readFileSync(profile(), 'utf8');
    expect(text).toContain('public class Profile {');
    expect(text).toContain('return name.Trim();');
    expect(text).not.toContain('ToUpper');

    const old = await hive.conflictDetail(cell.id, 'src/Old.cs');
    expect(old).toMatchObject({ kind: 'deletedByBees', bees: null, team: 'class Old { int x; }\n' });
    await hive.resolveConflict(cell.id, 'src/Old.cs', { side: 'bees' });
    expect(fs.existsSync(path.join(folder, 'src', 'Old.cs'))).toBe(false);

    c = store.cell(cell.id)!;
    expect(c.conflicts).toEqual([]);
    expect((await hive.cellChanges(cell.id)).files.map((f) => f.path)).toEqual(['src/Old.cs', 'src/Profile.cs', 'src/ProfileValidator.cs']);
    await hive.queen.markMerged(cell.id);
    expect(store.cell(cell.id)!.status).toBe('merged');
  });

  it("can settle every conflict with the team's version at once", async () => {
    await openTask(() => {
      fs.writeFileSync(profile(), fs.readFileSync(profile(), 'utf8').replace('return name;', 'return name.ToUpper();'));
    });
    const r = await hive.syncProject('voyage', 'team');
    expect(r.conflicts).toBe(0);
    expect(r.message).toContain("settled by keeping the team's version");
    expect(fs.readFileSync(profile(), 'utf8')).toContain('ToUpper');
    expect(fs.existsSync(path.join(folder, 'src', 'ProfileValidator.cs'))).toBe(true); // other bee changes are back
  });

  it('keeps a byte-exact file that is not UTF-8 (old Windows encoding)', async () => {
    const latin = Buffer.from('// Caf\xe9\nclass A {\n  int a;\n}\n', 'latin1');
    fs.writeFileSync(path.join(folder, 'src', 'Legacy.cs'), latin);
    const runnerLegacy: BeeRunner = {
      async run(o: BeeRunOptions): Promise<BeeRunResult> {
        const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
        if (bee === 'Coder') fs.writeFileSync(path.join(o.cwd, 'src', 'Legacy.cs'), Buffer.from('// Caf\xe9\nclass A {\n  int b;\n}\n', 'latin1'));
        return { text: 'ok\nAUTOHIVE_RESULT {"status": "done", "summary": "ok"}', isError: false, costUsd: 0, timedOut: false, stopped: false };
      }
    };
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = runnerLegacy;
    const cell = await openTask(() => fs.writeFileSync(path.join(folder, 'src', 'Legacy.cs'), Buffer.from('// Caf\xe9\nclass A {\n  int c;\n}\n', 'latin1')));
    await hive.syncProject('voyage');
    await hive.resolveConflict(cell.id, 'src/Legacy.cs', { choices: ['both'] });
    expect(fs.readFileSync(path.join(folder, 'src', 'Legacy.cs'))).toEqual(Buffer.from('// Caf\xe9\nclass A {\n  int c;\n  int b;\n}\n', 'latin1'));
  });
});

describe("only the bees' own changes show in a task", () => {
  /** Like Claude Code: reports the files it writes. `alsoDuringRun` simulates you editing in Visual Studio while the bee works. */
  const reporting = (alsoDuringRun?: () => void): BeeRunner => ({
    async run(o: BeeRunOptions): Promise<BeeRunResult> {
      const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
      const tools: { name: string; input: Record<string, unknown> }[] = [{ name: 'Read', input: { file_path: path.join(o.cwd, 'src', 'Profile.cs') } }];
      if (bee === 'Coder') {
        const f = path.join(o.cwd, 'src', 'Profile.cs');
        fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('return name;', 'return name.Trim();'));
        tools.push({ name: 'Edit', input: { file_path: f } });
        alsoDuringRun?.();
      }
      tools.push({ name: 'Bash', input: { command: 'dotnet build' } });
      return { text: 'ok\nAUTOHIVE_RESULT {"status": "done", "summary": "ok"}', isError: false, costUsd: 0, timedOut: false, stopped: false, tools };
    }
  });
  const prof = () => path.join(folder, 'src', 'Profile.cs');
  async function start(r: BeeRunner) {
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = r;
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual', syncBeforeTask: false }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    await hive.newCell('voyage', 'Trim', 'x', null);
    await settle();
    const c = store.cells()[0];
    expect(c.status).toBe('honey');
    return c;
  }

  it('your own edits and Get Latest in Visual Studio after the bees finished are not shown as theirs', async () => {
    const c = await start(reporting());
    // You work in Visual Studio: a new file, an edit to another file, and an edit to the bees' file.
    write(path.join(folder, 'src', 'Mine.cs'), 'class Mine {}\n');
    fs.appendFileSync(path.join(folder, 'src', 'Old.cs'), '// checked in by me\n');
    fs.writeFileSync(prof(), fs.readFileSync(prof(), 'utf8').replace('class Profile {', 'public class Profile {'));
    const files = (await hive.cellChanges(c.id)).files;
    expect(files.map((f) => [f.path, f.additions, f.deletions])).toEqual([['src/Profile.cs', 1, 1]]);
    const d = await hive.fileDiff(c.id, 'src/Profile.cs');
    expect(d.before).toContain('public class Profile {'); // your line is part of the starting point
    expect(d.after).toContain('return name.Trim();');
    // Undo takes out only the bees' line and keeps yours.
    await hive.undoFiles(c.id, ['src/Profile.cs']);
    expect(fs.readFileSync(prof(), 'utf8')).toContain('public class Profile {');
    expect(fs.readFileSync(prof(), 'utf8')).toContain('return name;');
    expect(fs.existsSync(path.join(folder, 'src', 'Mine.cs'))).toBe(true);
    expect((await hive.cellChanges(c.id)).files).toEqual([]);
  });

  it('edits you make while a bee is running are not counted as the bee’s', async () => {
    const c = await start(reporting(() => write(path.join(folder, 'src', 'Parallel.cs'), 'class Parallel {}\n')));
    expect((await hive.cellChanges(c.id)).files.map((f) => f.path)).toEqual(['src/Profile.cs']);
    expect(store.cell(c.id)!.note).toContain('1 file changed');
    // A finished task keeps showing only its own changes.
    write(path.join(folder, 'src', 'Later.cs'), 'class Later {}\n');
    await hive.queen.markMerged(c.id);
    expect((await hive.cellChanges(c.id)).files.map((f) => f.path)).toEqual(['src/Profile.cs']);
  });

  it('sorts out a task started before this was tracked, from the bees’ run logs', async () => {
    const c = await start(reporting());
    const runs = (store as unknown as { runs: (id: string) => { logFile: string; beeId: string }[] }).runs(c.id);
    for (const r of runs) {
      const lines = r.beeId === 'coder' ? [JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: prof() } }] } })] : [];
      fs.writeFileSync(r.logFile, lines.join('\n') + '\n');
    }
    const old = store.cell(c.id)!;
    old.beeFiles = undefined;
    old.lastRef = undefined;
    store.saveCell(old);
    fs.appendFileSync(path.join(folder, 'src', 'Old.cs'), '// mine, checked in\n');
    expect((await hive.cellChanges(c.id)).files.map((f) => f.path)).toEqual(['src/Profile.cs']);
  });
});

describe('Git project in its own branch: compare and undo', () => {
  it('shows the branch changes and undoes chosen files with a commit', async () => {
    const repo = tmp('repo-');
    const g = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
    g(['init', '-q', '-b', 'main']);
    write(path.join(repo, 'src', 'Profile.cs'), 'class Profile {\n  string Name(string name) {\n    return name;\n  }\n}\n');
    write(path.join(repo, 'src', 'Old.cs'), 'class Old {}\n');
    write(path.join(repo, '.gitignore'), 'bin/\nobj/\n'); // as real .NET repositories have
    g(['add', '.']);
    g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);
    g(['config', 'user.name', 't']);
    g(['config', 'user.email', 't@t']);

    await hive.saveProject(normalizeProject({ id: 'git', name: 'Git', repoPath: repo, pickUpMode: 'manual', workMode: 'separate' }));
    store.setConfig({ ...store.getConfig(), mode: 'semi', gates: { plan: false, push: true }, paused: false });
    await hive.newCell('git', 'Trim profile names', 'x', null);
    await settle();
    const cell = store.cells()[0];
    expect(cell.status).toBe('approval'); // waiting to push
    expect(cell.worktree).toContain(path.join('worktrees', 'git'));
    expect(fs.readFileSync(path.join(repo, 'src', 'Profile.cs'), 'utf8')).toContain('return name;'); // own checkout untouched

    expect((await hive.cellChanges(cell.id)).files.map((c) => `${c.status} ${c.path}`)).toEqual(['deleted src/Old.cs', 'modified src/Profile.cs', 'added src/ProfileValidator.cs']);
    await hive.undoFiles(cell.id, ['src/Old.cs']);
    expect((await hive.cellChanges(cell.id)).files.map((c) => c.path)).toEqual(['src/Profile.cs', 'src/ProfileValidator.cs']);
    expect(g(['log', '-1', '--format=%s'], cell.worktree)).toContain('undo 1 file');

    // After merging, the work folder is gone but the branch can still be read.
    await hive.queen.markMerged(cell.id);
    expect(fs.existsSync(cell.worktree)).toBe(false);
    const after = await hive.cellChanges(cell.id);
    expect(after.files.map((c) => c.path)).toEqual(['src/Profile.cs', 'src/ProfileValidator.cs']);
    expect(after.canUndo).toBe(false);
    expect(after.note).toContain('Read-only');
  });
});

describe('Git project worked on directly', () => {
  it('works only when the folder is on the chosen branch, and never switches it', async () => {
    const repo = tmp('repo-');
    const g = (args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString().trim();
    g(['init', '-q', '-b', 'main']);
    write(path.join(repo, 'src', 'Profile.cs'), 'class Profile {\n  string Name(string name) {\n    return name;\n  }\n}\n');
    write(path.join(repo, 'src', 'Old.cs'), 'class Old {}\n');
    g(['add', '.']);
    g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);
    g(['branch', 'Surya']);

    expect(await hive.listBranches(repo)).toEqual({ current: 'main', local: ['Surya', 'main'], remote: [] });
    await hive.saveProject(normalizeProject({ id: 'rs', name: 'ReportingService', repoPath: repo, workMode: 'direct', workBranch: 'Surya', pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    await hive.newCell('rs', 'Trim names', 'x', null);
    await settle();
    let c = store.cells()[0];
    expect(c.status).toBe('escalated');
    expect(c.note).toContain('on branch "main"');
    expect(g(['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main'); // not switched by AutoHive

    g(['checkout', '-q', 'Surya']);
    hive.queen.retry(c.id, '');
    await settle();
    c = store.cells()[0];
    expect(c.status).toBe('honey');
    expect(c.branch).toBe('Surya');
    expect(c.note).toContain('commit them yourself');
    const status = g(['status', '--porcelain']); // uncommitted, left for the developer
    expect(status).toContain('src/Profile.cs');
    expect(status).toContain('src/Old.cs');
  });
});

describe('clean-up', () => {
  it('removes finished tasks and their files, keeps open ones, and reports space', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    await hive.newCell('voyage', 'Done one', 'x', null);
    await settle();
    const done = store.cells()[0];
    await hive.queen.markMerged(done.id);
    await hive.newCell('voyage', 'Still open', 'y', null);

    const report = await hive.storageReport();
    expect(report.find((r) => r.key === 'finished')!.count).toBe(1);
    expect(report.find((r) => r.key === 'snapshots')!.count).toBe(1);

    const r = await hive.cleanup({ finishedOlderThanDays: 0, removeFromHistory: true, logs: true, keepBackups: 3, leftoverWorktrees: true, snapshots: false, compact: true });
    expect(r.removedTasks).toBe(1);
    expect(store.cells().map((c) => c.title)).toEqual(['Still open']);
    expect(store.runs(done.id)).toEqual([]);
    expect(fs.existsSync(path.join(hive.getState().settings.dataDir!, 'cells', done.id))).toBe(false);
  });
});

describe('bee steps, previews and the team summary', () => {
  it('shows every step with its whole answer and your decisions', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual', syncBeforeTask: false }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    const id = await hive.newCell('voyage', 'Trim', 'x', null);
    await settle();
    const steps = hive.cellSteps(id);
    expect(steps.map((s) => s.beeName)).toEqual(['Triage', 'Planner', 'Coder', 'Tester', 'Reviewer', 'Reporter']);
    expect(steps[1].output).toBe('Planner done');
    expect(steps[1].rules.some((r) => r.includes('PAL database'))).toBe(true); // TFVC project
  });

  it('previews pictures, PDFs, Markdown, Word text and plain text', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    const id = await hive.newCell('voyage', 'Look', 'x', null);
    await hive.addAttachments(id, [{ name: 'shot.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }, { name: 'notes.md', data: Buffer.from('# Hello') }], 'you');
    const files = store.cell(id)!.attachments!;
    expect(hive.attachmentPreview(id, files[0].file)).toMatchObject({ kind: 'image', dataUrl: expect.stringMatching(/^data:image\/png;base64,/) });
    expect(hive.attachmentPreview(id, files[1].file)).toMatchObject({ kind: 'markdown', text: '# Hello' });
    expect(hive.previewFile('a.pdf', Buffer.from('%PDF-1.4')).kind).toBe('pdf');
    expect(hive.previewFile('q.sql', Buffer.from('SELECT 1')).text).toBe('SELECT 1');
  });

  it('writes the summary once from the saved work, then reuses it', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual', syncBeforeTask: false }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    const id = await hive.newCell('voyage', 'Trim names', 'x', null);
    await settle();
    let prompt = '';
    (hive as unknown as { d: { runner: BeeRunner } }).d.runner = {
      async run(o: BeeRunOptions) {
        prompt = o.prompt;
        return { text: '## The requirement\nTrim names.\n## Solution\nTrim() added.', isError: false, costUsd: 0.002, timedOut: false, stopped: false };
      }
    };
    const r = await hive.taskReport(id);
    expect(r).toContain('## Solution');
    expect(prompt).toContain('## The requirement');
    expect(prompt).toContain('Coder done');
    expect(prompt).toContain('src/Profile.cs');
    prompt = '';
    await hive.taskReport(id);
    expect(prompt).toBe(''); // kept, not written again
    const { html, fileName } = await hive.reportHtml(id, false);
    expect(html).toContain('<h2>Solution</h2>');
    expect(html).toContain('src/Profile.cs');
    expect(html).not.toContain('Claude usage');
    expect(fileName).toBe('Trim names - summary.pdf');
    expect((await hive.reportHtml(id, true)).html).toContain('Claude usage');
  });

  it('adds the Investigator once to an existing hive, after Triage', async () => {
    store.deleteBee('investigator');
    store.setConfig({ ...store.getConfig(), seenBees: [] });
    store.saveNow();
    // Re-open the same data folder as a fresh start would.
    const dir = (hive as unknown as { requireDir: () => string }).requireDir();
    const again = new Hive({
      settings: new SettingsStore(tmp('prof-'), tmp('exe-')),
      runner,
      fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
      secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
      onChange: () => undefined,
      onMoveProgress: () => undefined,
      version: 'test'
    });
    await again.setupDataFolder(dir, 'profile');
    again.queen.stopTimer();
    const s2 = (again as unknown as { store: Store }).store;
    const ids = [...s2.bees()].sort((a, b) => a.order - b.order).map((b) => b.id);
    // The Lead bee (0.8) is added too, before the others.
    expect(ids[0]).toBe('lead');
    expect(ids.slice(1, 4)).toEqual(['triage', 'investigator', 'planner']);
    // Deleted later, it stays deleted.
    s2.deleteBee('investigator');
    s2.saveNow();
    const third = new Hive({
      settings: new SettingsStore(tmp('prof-'), tmp('exe-')),
      runner,
      fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
      secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
      onChange: () => undefined,
      onMoveProgress: () => undefined,
      version: 'test'
    });
    await third.setupDataFolder(dir, 'profile');
    third.queen.stopTimer();
    expect((third as unknown as { store: Store }).store.bees().some((b) => b.id === 'investigator')).toBe(false);
  });
});

describe('notes, search, related tasks, health', () => {
  it('saves only the facts you tick, searches history, and finds related tasks', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual', syncBeforeTask: false }));
    const a = await hive.newCell('voyage', 'Fix USP_Notification_User timeout', 'UPPER(NAME) scan', null);
    const s = store.cell(a)!;
    s.learned = ['Logs are in C:\\Logs', 'Wrong guess'];
    store.saveCell(s);
    hive.saveLearned(a, ['Logs are in C:\\Logs']);
    expect(store.projects()[0].notes!.map((n) => n.text)).toEqual(['Logs are in C:\\Logs']);
    expect(store.cell(a)!.learned).toBeUndefined();
    await new Promise((r) => setTimeout(r, 5));
    const b = await hive.newCell('voyage', 'Again slow: usp_notification_user', 'x', null);
    expect(hive.searchHistory('usp_notification_user').sort()).toEqual([a, b].sort());
    expect(hive.searchHistory('timeout upper')).toEqual([a]);
    expect(hive.relatedTasks(b)).toEqual([{ id: a, title: 'Fix USP_Notification_User timeout', why: 'mentions usp_notification_user' }]);
    expect(hive.relatedTasks(a)).toEqual([]); // only earlier tasks
  });

  it('checks the tools and folders', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    const items = await hive.healthCheck(false);
    expect(items.find((i) => i.key === 'git')!.ok).toBe(true);
    expect(items.find((i) => i.key === 'folder-voyage')!.ok).toBe(true);
    expect(items.some((i) => i.key === 'disk')).toBe(true);
    expect(hive.preflight({ ...store.projects()[0], repoPath: path.join(folder, 'nope') })).toContain('not there any more');
  });
});

describe('files a bee made by mistake (0.8)', () => {
  it('removes only files the bee created in this task, and the empty folder it made', async () => {
    class Stray implements BeeRunner {
      async run(o: BeeRunOptions): Promise<BeeRunResult> {
        const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
        if (bee !== 'Coder') return { text: 'ok\nAUTOHIVE_RESULT {"status": "done", "summary": "ok"}', isError: false, costUsd: 0, timedOut: false, stopped: false };
        write(path.join(o.cwd, 'src', 'Profile.cs'), 'class Profile { /* changed */ }\n');
        write(path.join(o.cwd, 'Claude outputs', 'ALLCSC_Validation.sql'), 'SELECT 1;\n');
        // It also names a file that was there before the task: never removed.
        const j = { status: 'done', summary: 'ok', remove: ['Claude outputs\\ALLCSC_Validation.sql', 'src/Old.cs'] };
        return { text: `ok\nAUTOHIVE_RESULT ${JSON.stringify(j)}`, isError: false, costUsd: 0, timedOut: false, stopped: false };
      }
    }
    (hive.queen as unknown as { d: { runner: BeeRunner } }).d.runner = new Stray();
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    const c = await hive.newCell('voyage', 'Stray', 'x', null, { beeIds: ['coder'] });
    await settle();
    expect(fs.existsSync(path.join(folder, 'Claude outputs'))).toBe(false);
    expect(fs.existsSync(path.join(folder, 'src', 'Old.cs'))).toBe(true);
    expect(fs.readFileSync(path.join(folder, 'src', 'Profile.cs'), 'utf8')).toContain('changed');
    expect((await hive.cellChanges(c)).files.map((f) => f.path)).toEqual(['src/Profile.cs']);
  });
});

describe('morning summary (0.8)', () => {
  it('says what happened since you last looked, only in Semi/Full auto and after 6 hours', async () => {
    await hive.saveProject(normalizeProject({ id: 'voyage', name: 'VOYAGE', repoPath: folder, pickUpMode: 'manual' }));
    const yesterday = new Date(Date.now() - 14 * 3600_000);
    store.setConfig({ ...store.getConfig(), mode: 'semi', lastSeenAt: yesterday.toISOString() });
    expect(hive.morningSummary()).toBeNull(); // nothing happened
    const id = await hive.newCell('voyage', 'Task', 'x', null);
    const c = store.cell(id)!;
    c.status = 'honey';
    c.finishedAt = new Date().toISOString();
    store.saveCell(c);
    const m = hive.morningSummary()!;
    expect(m.body).toMatch(/^1 task ready for review · \$0\.00 used$/);
    store.setConfig({ ...store.getConfig(), mode: 'manual' });
    expect(hive.morningSummary()).toBeNull();
    store.setConfig({ ...store.getConfig(), mode: 'full', lastSeenAt: new Date(Date.now() - 3600_000).toISOString() });
    expect(hive.morningSummary()).toBeNull(); // looked an hour ago
  });
});
