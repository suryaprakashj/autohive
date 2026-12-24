import { gitCmd } from './util';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Conflict, ConflictDetail, MergeChoice, MergePolicy, MergeSegment } from '../shared/types';
import type { ChangeTracker } from './changes';

/** Marker lines longer than anything a source file is likely to hold. */
const MARKER = 13;
const MAX_TEXT = 3_000_000;

const isBinary = (b: Buffer | null) => !!b && b.subarray(0, 8000).includes(0);
const same = (a: Buffer | null, b: Buffer | null) => (a === null ? b === null : b !== null && a.equals(b));

/** Text as it is stored: UTF-8 when the bytes are valid UTF-8, otherwise one character per byte, so writing back never changes a byte. */
export function decode(b: Buffer): { text: string; encoding: 'utf8' | 'latin1' } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), encoding: 'utf8' };
  } catch {
    return { text: b.toString('latin1'), encoding: 'latin1' };
  }
}

/** git merge-file: the three-way merge git itself uses. Returns the merged bytes and how many conflicts are left. */
export function mergeFile(team: Buffer, base: Buffer, bees: Buffer): Promise<{ out: Buffer; conflicts: number }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohive-merge-'));
  const f = (n: string, b: Buffer) => {
    const p = path.join(dir, n);
    fs.writeFileSync(p, b);
    return p;
  };
  const files = [f('team', team), f('base', base), f('bees', bees)];
  return new Promise((resolve, reject) => {
    execFile(
      gitCmd(),
      ['merge-file', '-p', `--marker-size=${MARKER}`, '-L', 'team', '-L', 'base', '-L', 'bees', ...files],
      { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (err, out) => {
        fs.rmSync(dir, { recursive: true, force: true });
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0;
        // 1..127: number of conflicts. Anything else is a failure of git itself.
        if (code < 0 || code > 127) reject(new Error(`git merge-file failed: ${String(err?.message ?? '')}`));
        else resolve({ out: out as Buffer, conflicts: code });
      }
    );
  });
}

/** Cut merge-file output into agreed parts and conflicting blocks. */
export function parseMerged(text: string): MergeSegment[] {
  const lines = text.split(/(?<=\n)/);
  const bare = (l: string) => l.replace(/\r?\n$/, '');
  const segs: MergeSegment[] = [];
  let sameText = '';
  let mode: 'same' | 'team' | 'bees' = 'same';
  let team = '';
  let bees = '';
  for (const line of lines) {
    const b = bare(line);
    if (mode === 'same' && (b === '<'.repeat(MARKER) + ' team' || b.startsWith('<'.repeat(MARKER) + ' '))) {
      if (sameText) segs.push({ kind: 'same', text: sameText });
      sameText = '';
      mode = 'team';
      team = bees = '';
    } else if (mode === 'team' && b === '='.repeat(MARKER)) {
      mode = 'bees';
    } else if (mode === 'bees' && b.startsWith('>'.repeat(MARKER))) {
      segs.push({ kind: 'conflict', team, bees });
      mode = 'same';
    } else if (mode === 'team') team += line;
    else if (mode === 'bees') bees += line;
    else sameText += line;
  }
  if (mode !== 'same') sameText += team + bees; // unterminated block: keep the text, never lose it
  if (sameText) segs.push({ kind: 'same', text: sameText });
  return segs;
}

/** Put a file together from its segments and a choice per conflicting block. */
export function assemble(segs: MergeSegment[], choices: MergeChoice[]): string {
  let i = 0;
  let out = '';
  for (const s of segs) {
    if (s.kind === 'same') {
      out += s.text;
      continue;
    }
    const c = choices[i++];
    if (!c) throw new Error('Choose a side for every conflict first.');
    if (c === 'team') out += s.team;
    else if (c === 'bees') out += s.bees;
    else out += s.team + (s.team && !s.team.endsWith('\n') ? '\n' : '') + s.bees;
  }
  return out;
}

export interface MergeBackResult {
  /** The bees' files written back unchanged (the team did not touch them). */
  restored: string[];
  /** Files both sides changed, combined cleanly. */
  combined: string[];
  /** Files left for the developer to choose. */
  conflicts: Conflict[];
  /** Conflicts settled by the chosen policy. */
  settled: { path: string; side: 'team' | 'bees' }[];
}

/**
 * Put the bees' changes back on top of the team's. base: the folder before the team's changes
 * (the task's old snapshot). team: the folder after Get latest. bees: the bees' version.
 * Where both changed a file, it is merged line by line, as git does. A conflicting file keeps
 * the team's version in the folder until the developer chooses (or the policy decides).
 */
export async function mergeBack(t: ChangeTracker, refs: { base: string; team: string; bees: string }, files: string[], teamChanged: Set<string>, policy: MergePolicy): Promise<MergeBackResult> {
  const r: MergeBackResult = { restored: [], combined: [], conflicts: [], settled: [] };
  for (const file of files) {
    const bees = await t.blob(refs.bees, file);
    if (!teamChanged.has(file)) {
      t.writeFile(file, bees);
      r.restored.push(file);
      continue;
    }
    const [base, team] = [await t.blob(refs.base, file), await t.blob(refs.team, file)];
    if (same(team, bees)) {
      r.combined.push(file); // both made the same change
      continue;
    }
    let kind: Conflict['kind'] | null = null;
    if (team === null) kind = 'deletedByTeam';
    else if (bees === null) kind = 'deletedByBees';
    else if (isBinary(team) || isBinary(bees) || isBinary(base) || team.length > MAX_TEXT || bees.length > MAX_TEXT) kind = 'binary';
    else {
      const m = await mergeFile(team, base ?? Buffer.alloc(0), bees);
      if (m.conflicts === 0) {
        t.writeFile(file, m.out);
        r.combined.push(file);
        continue;
      }
      kind = 'both';
    }
    if (policy === 'ask') {
      r.conflicts.push({ path: file, kind });
      // The folder keeps the team's version (already there after Get latest) until the developer chooses.
    } else {
      t.writeFile(file, policy === 'team' ? team : bees);
      r.settled.push({ path: file, side: policy });
    }
  }
  return r;
}

/** What the conflict window shows for one file. */
export async function conflictDetail(t: ChangeTracker, refs: { base: string; team: string; bees: string }, c: Conflict): Promise<ConflictDetail & { encoding: 'utf8' | 'latin1' }> {
  const [base, team, bees] = [await t.blob(refs.base, c.path), await t.blob(refs.team, c.path), await t.blob(refs.bees, c.path)];
  const text = (b: Buffer | null) => (b === null ? null : isBinary(b) ? '' : b.length > MAX_TEXT ? '' : decode(b).text);
  if (c.kind !== 'both' || !team || !bees) {
    return { path: c.path, kind: c.kind, segments: [], team: text(team), bees: text(bees), tooLarge: (team?.length ?? 0) > MAX_TEXT || (bees?.length ?? 0) > MAX_TEXT, encoding: 'utf8' };
  }
  const m = await mergeFile(team, base ?? Buffer.alloc(0), bees);
  const d = decode(m.out);
  return { path: c.path, kind: c.kind, segments: parseMerged(d.text), team: null, bees: null, tooLarge: false, encoding: d.encoding };
}
