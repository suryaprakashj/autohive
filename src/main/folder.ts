import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { FolderCheck, MoveProgress } from '../shared/types';
import { DB_FILE, checkDatabaseFile } from './db';

/** Folders in the data folder that hold git worktrees: they are moved with git, not copied. */
export const WORKTREES = 'worktrees';

export function folderSize(dir: string): number {
  let total = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else
        try {
          total += fs.statSync(full).size;
        } catch {
          /* vanished */
        }
    }
  };
  walk(dir);
  return total;
}

/** Why a folder is a poor home for a SQLite database, or null if it is fine. */
export function riskyLocation(p: string): string | null {
  if (/^\\\\/.test(p) || /^\/\//.test(p)) return 'This is a network folder. The database can lock up or break on network drives.';
  const od = [process.env.OneDrive, process.env.OneDriveCommercial, process.env.OneDriveConsumer].filter(Boolean) as string[];
  if (od.some((o) => p.toLowerCase().startsWith(o.toLowerCase())) || /[\\/]OneDrive( - [^\\/]+)?([\\/]|$)/i.test(p))
    return 'This folder is synced by OneDrive. Syncing can corrupt the database while AutoHive writes to it.';
  if (/[\\/](Dropbox|Google Drive|SharePoint)([\\/]|$)/i.test(p)) return 'This folder is synced to the cloud. Syncing can corrupt the database.';
  return null;
}

export async function checkFolder(p: string, forUse = false): Promise<FolderCheck> {
  const c: FolderCheck = { path: p, exists: false, writable: false, empty: true, hasHive: false, freeBytes: null, risky: null, problems: [] };
  if (!p || !path.isAbsolute(p)) {
    c.problems.push('Choose a full folder path, such as D:\\AutoHive-Data.');
    return c;
  }
  c.risky = riskyLocation(p);
  c.exists = fs.existsSync(p);
  const probeDir = c.exists ? p : nearestExisting(p);
  if (c.exists) {
    if (!fs.statSync(p).isDirectory()) {
      c.problems.push('That path is a file, not a folder.');
      return c;
    }
    const entries = fs.readdirSync(p).filter((e) => !/^(desktop\.ini|thumbs\.db|\.ds_store)$/i.test(e));
    c.empty = entries.length === 0;
    c.hasHive = fs.existsSync(path.join(p, DB_FILE));
  }
  if (probeDir) {
    try {
      const probe = path.join(probeDir, `.autohive-write-test-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe);
      c.writable = true;
    } catch {
      c.problems.push('AutoHive cannot write to this folder. Pick one you have write access to.');
    }
    try {
      const s = fs.statfsSync(probeDir);
      c.freeBytes = s.bavail * s.bsize;
    } catch {
      /* unknown */
    }
  } else c.problems.push('Neither this folder nor any folder above it exists.');
  if (forUse) {
    if (!c.hasHive) c.problems.push('There is no AutoHive data in this folder.');
    else if (!(await checkDatabaseFile(path.join(p, DB_FILE)))) c.problems.push('The AutoHive database in this folder is damaged.');
  } else if (c.exists && !c.empty) c.problems.push('The folder is not empty. Choose an empty or new folder, or use the data already there.');
  return c;
}

function nearestExisting(p: string): string | null {
  let d = path.dirname(p);
  while (d && !fs.existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return d || null;
}

function listFiles(root: string, skipTop: string[]): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (!rel && skipTop.includes(e.name)) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile() && !e.name.endsWith('.tmp')) out.push(r);
    }
  };
  walk('');
  return out;
}

const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');

export interface WorktreeRef {
  repo: string;
  path: string;
}

export interface MoveHooks {
  /** Stop the hive and close the database so nothing writes during the move. */
  pause(): Promise<void>;
  closeDb(): void;
  moveWorktree(repo: string, from: string, to: string): Promise<void>;
  /** Point AutoHive at the new folder and open the database there. */
  switchTo(dir: string): Promise<void>;
  /** On failure: reopen the database in the old folder. */
  reopenOld(): Promise<void>;
  resume(): Promise<void>;
  progress(p: MoveProgress): void;
}

/**
 * Move the data folder safely: copy, verify every file, move worktrees with git, switch,
 * and only then remove the old copy. Any failure before the switch leaves AutoHive on the
 * old folder with nothing lost.
 */
export async function moveDataFolder(from: string, to: string, keepOld: boolean, worktrees: WorktreeRef[], h: MoveHooks): Promise<void> {
  const created: string[] = [];
  const moved: { repo: string; from: string; to: string }[] = [];
  let switched = false;
  try {
    h.progress({ step: 'check', done: 0, total: 1, message: 'Checking the new folder' });
    const check = await checkFolder(to);
    if (check.problems.length) throw new Error(check.problems.join(' '));
    if (path.resolve(to).toLowerCase().startsWith(path.resolve(from).toLowerCase() + path.sep)) throw new Error('The new folder cannot be inside the current data folder.');
    const files = listFiles(from, [WORKTREES]);
    const total = files.reduce((s, f) => s + fs.statSync(path.join(from, f)).size, 0);
    if (check.freeBytes !== null && check.freeBytes < total * 1.2 + 50e6) throw new Error('There is not enough free space in the new folder.');

    h.progress({ step: 'pause', done: 0, total: 1, message: 'Pausing the hive' });
    await h.pause();
    h.closeDb();

    let done = 0;
    fs.mkdirSync(to, { recursive: true });
    for (const f of files) {
      const dest = path.join(to, f);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(from, f), dest);
      created.push(dest);
      done += fs.statSync(dest).size;
      h.progress({ step: 'copy', done, total, message: `Copying ${f}` });
    }

    h.progress({ step: 'verify', done: 0, total: files.length, message: 'Checking every copied file' });
    files.forEach((f, i) => {
      if (sha(path.join(from, f)) !== sha(path.join(to, f))) throw new Error(`The copy of ${f} does not match the original.`);
      h.progress({ step: 'verify', done: i + 1, total: files.length, message: `Checked ${f}` });
    });
    if (fs.existsSync(path.join(from, DB_FILE)) && !(await checkDatabaseFile(path.join(to, DB_FILE)))) throw new Error('The copied database failed its integrity check.');

    for (const [i, w] of worktrees.entries()) {
      if (!fs.existsSync(w.path)) continue;
      const rel = path.relative(from, w.path);
      const target = path.join(to, rel);
      h.progress({ step: 'worktrees', done: i, total: worktrees.length, message: `Moving work folder ${path.basename(w.path)}` });
      await h.moveWorktree(w.repo, w.path, target);
      moved.push({ repo: w.repo, from: w.path, to: target });
    }

    h.progress({ step: 'switch', done: 0, total: 1, message: 'Switching to the new folder' });
    await h.switchTo(to);
    switched = true;

    if (!keepOld) {
      h.progress({ step: 'cleanup', done: 0, total: 1, message: 'Removing the old folder' });
      for (const f of files) fs.rmSync(path.join(from, f), { force: true });
      removeEmptyDirs(from);
    }
    h.progress({ step: 'resume', done: 0, total: 1, message: 'Resuming the hive' });
    await h.resume();
    h.progress({ step: 'done', done: 1, total: 1, message: 'Your data is in the new folder.' });
  } catch (e) {
    if (!switched) {
      for (const m of moved.reverse()) await h.moveWorktree(m.repo, m.to, m.from).catch(() => undefined);
      for (const f of created) fs.rmSync(f, { force: true });
      if (fs.existsSync(to)) removeEmptyDirs(to);
      await h.reopenOld();
      await h.resume().catch(() => undefined);
    }
    const message = `${(e as Error).message} ${switched ? '' : 'AutoHive is still using the old folder and nothing was lost.'}`.trim();
    h.progress({ step: 'failed', done: 0, total: 1, message });
    throw new Error(message);
  }
}

function removeEmptyDirs(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) removeEmptyDirs(path.join(dir, e.name));
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    /* in use */
  }
}
