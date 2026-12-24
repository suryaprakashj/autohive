import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface GitInfo {
  ok: boolean;
  /** The git that works ("git" when it is on the PATH). */
  path: string;
  version: string;
}

function version(cmd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, ['--version'], { timeout: 15_000, windowsHide: true }, (err, out) => resolve(err ? null : String(out).trim().split(/\r?\n/)[0] || null));
  });
}

/** Where Git for Windows installs: for everyone (Program Files) or, without admin rights, for you. */
export function gitPlaces(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  const add = (base: string | undefined, ...rest: string[]) => base && out.push(path.join(base, ...rest));
  add(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe');
  add(env.ProgramFiles, 'Git', 'cmd', 'git.exe');
  add(env['ProgramFiles(x86)'], 'Git', 'cmd', 'git.exe');
  add(env.ProgramW6432, 'Git', 'cmd', 'git.exe');
  add(env.USERPROFILE, 'scoop', 'shims', 'git.exe');
  return [...new Set(out)];
}

/**
 * Find a Git that works: the one you set in Settings, then "git" on the PATH, then the places
 * Git for Windows installs to. AutoHive needs Git for every project: it records the folder with
 * it (privately, in its own data folder) so it can show and undo only the bees' changes.
 */
export async function findGit(custom: string, env: NodeJS.ProcessEnv = process.env): Promise<GitInfo> {
  // For checking the screens of a PC without Git.
  if (env.AUTOHIVE_PRETEND_NO_GIT === '1') return { ok: false, path: '', version: '' };
  const tries = [custom.trim(), 'git', ...(process.platform === 'win32' ? gitPlaces(env) : [])].filter(Boolean);
  for (const t of tries) {
    if (t !== 'git' && !fs.existsSync(t)) continue;
    const v = await version(t);
    if (v) return { ok: true, path: t, version: v };
  }
  return { ok: false, path: '', version: '' };
}
