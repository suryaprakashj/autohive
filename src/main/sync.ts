import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '../shared/types';
import { explainGitError, gitEnv } from './gitenv';
import { run } from './util';

/** Where Visual Studio keeps the TFVC command line (tf.exe). */
export function findTf(env: NodeJS.ProcessEnv = process.env): string | null {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean) as string[];
  for (const root of roots) {
    const vs = path.join(root, 'Microsoft Visual Studio');
    let years: string[] = [];
    try {
      years = fs.readdirSync(vs).sort().reverse();
    } catch {
      continue;
    }
    for (const year of years) {
      let editions: string[] = [];
      try {
        editions = fs.readdirSync(path.join(vs, year));
      } catch {
        continue;
      }
      for (const ed of editions) {
        const tf = path.join(vs, year, ed, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'TeamFoundation', 'Team Explorer', 'TF.exe');
        if (fs.existsSync(tf)) return tf;
      }
    }
  }
  return null;
}

export interface SyncResult {
  ok: boolean;
  message: string;
}

/**
 * Bring a project up to date with the server, the same way Visual Studio's Get Latest or a
 * pull would. Never forces anything: when it is not safe (uncommitted changes, another branch),
 * it says so and leaves the folder as it is.
 */
export async function syncProject(p: Project, tfPath: string | null = findTf()): Promise<SyncResult> {
  const env = gitEnv();
  if (p.vcs === 'git') {
    if (p.workMode === 'separate') {
      // Tasks start from the server's copy of the base branch: keep it fresh.
      const r = await run('git', ['fetch', 'origin', '--prune'], { cwd: p.repoPath, env, timeoutMs: 300_000 });
      return r.code === 0 ? { ok: true, message: 'Fetched the latest from the server.' } : { ok: false, message: explainGitError(`git fetch failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`) };
    }
    const branch = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: p.repoPath, env })).stdout.trim();
    if (p.workBranch && branch !== p.workBranch) return { ok: false, message: `Not updated: your folder is on branch ${branch}, not ${p.workBranch}.` };
    const dirty = (await run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: p.repoPath, env })).stdout.trim();
    if (dirty) return { ok: false, message: 'Not updated: the folder has uncommitted changes. Commit them, then sync (or pull in Visual Studio).' };
    const r = await run('git', ['pull', '--ff-only'], { cwd: p.repoPath, env, timeoutMs: 300_000 });
    if (r.code !== 0) return { ok: false, message: explainGitError(`git pull failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`) };
    return { ok: true, message: /Already up to date/i.test(r.stdout) ? 'Already up to date.' : `Updated ${branch} from the server.` };
  }
  if (p.vcs === 'tfvc') {
    if (!tfPath) return { ok: false, message: "Visual Studio's tf.exe was not found, so AutoHive cannot get latest itself. Use Get Latest in Visual Studio; AutoHive uses your folder as it is." };
    const r = await run(tfPath, ['get', '.', '/recursive', '/noprompt'], { cwd: p.repoPath, env, timeoutMs: 600_000 });
    const out = (r.stdout + '\n' + r.stderr).trim();
    if (r.code === 0) {
      const files = out.split(/\r?\n/).filter((l) => /^(Getting|Replacing|Deleting|Adding) /i.test(l.trim())).length;
      return { ok: true, message: /All files are up to date/i.test(out) ? 'Already up to date.' : `Got latest from TFS${files ? ` (${files} files)` : ''}.` };
    }
    return { ok: false, message: `Sync did not finish${/conflict/i.test(out) ? ' because of conflicts: resolve them in Visual Studio' : ''}: ${out.slice(-300)}` };
  }
  return { ok: true, message: 'This folder has no version control, so there is nothing to sync.' };
}
