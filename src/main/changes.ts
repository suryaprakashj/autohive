import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FileChange, FileDiff } from '../shared/types';
import { gitCmd, run } from './util';

/** Files and folders a snapshot never records: build output, dependencies, IDE and TFS state. */
const SNAPSHOT_EXCLUDES = [
  '.git/', '$tf/', '$TF/', 'bin/', 'obj/', 'node_modules/', 'packages/', '.vs/', '.idea/', '.angular/', 'dist/', 'TestResults/',
  'coverage/', '*.suo', '*.user', '*.log', '*.cache', 'Thumbs.db', 'desktop.ini'
];

const MAX_DIFF_BYTES = 1_500_000;

async function git(args: string[], cwd?: string, input?: string): Promise<string> {
  const r = await run('git', ['-c', 'core.quotepath=off', '-c', 'core.safecrlf=false', ...args], {
    cwd,
    input,
    timeoutMs: 600_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  });
  if (r.code !== 0) throw new Error(`git ${args.filter((a) => typeof a === 'string' && !a.startsWith('--git-dir') && !a.startsWith('--work-tree')).slice(0, 3).join(' ')} failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
  return r.stdout;
}

/**
 * Where a task's changes can be read and undone.
 * - direct mode: a private "snapshot" repository kept in the data folder, whose working tree is
 *   the developer's own project folder. Nothing is added to the project folder.
 * - separate mode: the task's own git worktree, compared with the commit it started from.
 */
export class ChangeTracker {
  private constructor(private prefix: string[], private cwd: string | undefined, readonly folder: string) {}

  /** Snapshot repository for a project folder (TFVC, plain folder, or Git used directly). */
  static async forFolder(snapshotDir: string, folder: string): Promise<ChangeTracker> {
    if (!fs.existsSync(path.join(snapshotDir, 'HEAD'))) {
      fs.mkdirSync(snapshotDir, { recursive: true });
      await git(['init', '--bare', '--quiet', snapshotDir]);
      await git(['--git-dir', snapshotDir, 'config', 'core.bare', 'false']);
      await git(['--git-dir', snapshotDir, 'config', 'core.autocrlf', 'false']);
      await git(['--git-dir', snapshotDir, 'config', 'core.longpaths', 'true']);
      await git(['--git-dir', snapshotDir, 'config', 'gc.auto', '0']);
    }
    fs.mkdirSync(path.join(snapshotDir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(snapshotDir, 'info', 'exclude'), SNAPSHOT_EXCLUDES.join('\n') + '\n');
    return new ChangeTracker(['--git-dir', snapshotDir, '--work-tree', folder], folder, folder);
  }

  /** The task's own worktree (separate mode). */
  static forWorktree(worktree: string): ChangeTracker {
    return new ChangeTracker([], worktree, worktree);
  }

  private g(args: string[], input?: string): Promise<string> {
    return git([...this.prefix, ...args], this.cwd, input);
  }

  /** Record the folder as it is now. Returns the snapshot's id. */
  async snapshot(message: string): Promise<string> {
    await this.g(['add', '-A']);
    await this.g(['-c', 'user.name=AutoHive', '-c', 'user.email=autohive@localhost', 'commit', '--quiet', '--allow-empty', '--no-verify', '-m', message]);
    return (await this.g(['rev-parse', 'HEAD'])).trim();
  }

  /** The commit checked out now (a task's own worktree). */
  async head(): Promise<string> {
    return (await this.g(['rev-parse', 'HEAD'])).trim();
  }

  /** The commit a branch started from: where it left the base branch. */
  async mergeBase(base: string, head = 'HEAD'): Promise<string> {
    for (const ref of [`origin/${base}`, base]) {
      try {
        return (await this.g(['merge-base', ref, head])).trim();
      } catch {
        /* try the local branch */
      }
    }
    return (await this.g(['rev-list', '--max-parents=0', head])).trim().split(/\r?\n/)[0];
  }

  async hasRef(ref: string): Promise<boolean> {
    try {
      await this.g(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Every file that differs between base and end, with added and removed line counts.
   * Without end, the files as they are on disk now are compared.
   */
  async list(base: string, end?: string): Promise<FileChange[]> {
    const range = end ? [base, end] : ['--cached', base];
    if (!end) await this.g(['add', '-A']);
    const status = await this.g(['diff', ...range, '--name-status', '--no-renames', '-z']);
    const numstat = await this.g(['diff', ...range, '--numstat', '--no-renames', '-z']);
    const counts = new Map<string, { a: number; d: number; bin: boolean }>();
    for (const entry of numstat.split('\0').filter(Boolean)) {
      const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(entry);
      if (m) counts.set(m[3], { a: m[1] === '-' ? 0 : Number(m[1]), d: m[2] === '-' ? 0 : Number(m[2]), bin: m[1] === '-' });
    }
    const parts = status.split('\0').filter(Boolean);
    const out: FileChange[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const code = parts[i][0];
      const file = parts[i + 1];
      const c = counts.get(file) ?? { a: 0, d: 0, bin: false };
      out.push({ path: file, status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified', additions: c.a, deletions: c.d, binary: c.bin });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  private async existedIn(base: string, file: string): Promise<boolean> {
    try {
      await this.g(['cat-file', '-e', `${base}:${file}`]);
      return true;
    } catch {
      return false;
    }
  }

  /** The file before (at the base) and after (at end, or on disk now). */
  async diff(base: string, file: string, end?: string): Promise<FileDiff> {
    const safe = this.inside(file);
    const before = (await this.existedIn(base, file)) ? await this.g(['show', `${base}:${file}`]) : '';
    const after = end
      ? Buffer.from((await this.existedIn(end, file)) ? await this.g(['show', `${end}:${file}`]) : '', 'utf8')
      : fs.existsSync(safe)
        ? fs.readFileSync(safe)
        : Buffer.alloc(0);
    const binary = before.includes('\0') || after.includes(0);
    const tooLarge = before.length > MAX_DIFF_BYTES || after.length > MAX_DIFF_BYTES;
    return { path: file, before: binary || tooLarge ? '' : before, after: binary || tooLarge ? '' : after.toString('utf8'), binary, tooLarge };
  }

  /** Put files back as they were at the base: restore changed and deleted files, remove added ones. */
  async undo(base: string, files: string[]): Promise<void> {
    for (const file of files) {
      const target = this.inside(file);
      if (await this.existedIn(base, file)) {
        await this.g(['checkout', base, '--', file]);
      } else {
        fs.rmSync(target, { force: true });
        await this.g(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', file]);
        removeEmptyParents(path.dirname(target), this.folder);
      }
    }
  }

  /** A whole-task diff as text, for the Reviewer and Reporter bees in direct mode. */
  async patch(base: string): Promise<string> {
    await this.g(['add', '-A']);
    return this.g(['diff', '--cached', '--no-renames', base]);
  }

  /** A file's bytes in a snapshot, or null if it did not exist there. */
  blob(ref: string, file: string): Promise<Buffer | null> {
    return new Promise((resolve) => {
      execFile(gitCmd(), [...this.prefix, 'cat-file', 'blob', `${ref}:${file}`], { cwd: this.cwd, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (err, out) =>
        resolve(err ? null : (out as Buffer))
      );
    });
  }

  /** Write (or, with null, delete) a file in the folder. */
  writeFile(file: string, data: Buffer | null): void {
    const target = this.inside(file);
    if (data === null) {
      fs.rmSync(target, { force: true });
      removeEmptyParents(path.dirname(target), this.folder);
      return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.writeFileSync(target, data);
    } catch (e) {
      // A read-only file (TFVC server workspace, or set by a tool): make it writable, as an editor would.
      if ((e as NodeJS.ErrnoException).code !== 'EPERM' && (e as NodeJS.ErrnoException).code !== 'EACCES') throw e;
      fs.chmodSync(target, 0o666);
      fs.writeFileSync(target, data);
    }
  }

  /**
   * A new snapshot made from base with some files replaced (or, with null, removed), without
   * touching the folder. Used to move other people's changes into the task's starting point.
   */
  async commitWith(base: string, updates: Map<string, Buffer | null>, message: string): Promise<string> {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autohive-idx-'));
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index'), GIT_AUTHOR_NAME: 'AutoHive', GIT_AUTHOR_EMAIL: 'autohive@localhost', GIT_COMMITTER_NAME: 'AutoHive', GIT_COMMITTER_EMAIL: 'autohive@localhost' };
    const x = (args: string[]) =>
      new Promise<string>((resolve, reject) =>
        execFile(gitCmd(), [...this.prefix, ...args], { cwd: this.cwd, env, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, out, errOut) =>
          err ? reject(new Error(`git ${args[0]} failed: ${String(errOut || err.message).slice(0, 300)}`)) : resolve(String(out).trim())
        )
      );
    try {
      await x(['read-tree', base]);
      let i = 0;
      for (const [file, data] of updates) {
        if (data === null) {
          await x(['update-index', '--force-remove', '--', file]);
          continue;
        }
        const f = path.join(tmp, `blob-${i++}`);
        fs.writeFileSync(f, data);
        const sha = await x(['hash-object', '-w', '--no-filters', f]);
        await x(['update-index', '--add', '--cacheinfo', `100644,${sha},${file}`]);
      }
      const tree = await x(['write-tree']);
      return await x(['commit-tree', tree, '-p', base, '-m', message]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** Never touch anything outside the tracked folder. */
  private inside(file: string): string {
    const full = path.resolve(this.folder, file);
    const root = path.resolve(this.folder) + path.sep;
    if (!full.startsWith(root)) throw new Error(`Refusing to touch a file outside the project folder: ${file}`);
    return full;
  }
}

function removeEmptyParents(dir: string, stopAt: string): void {
  const stop = path.resolve(stopAt);
  let d = path.resolve(dir);
  while (d.startsWith(stop + path.sep)) {
    try {
      if (fs.readdirSync(d).length) return;
      fs.rmdirSync(d);
    } catch {
      return;
    }
    d = path.dirname(d);
  }
}
