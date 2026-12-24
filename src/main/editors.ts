import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Visual Studio's devenv.exe (newest first), found where Visual Studio installs, like tf.exe. */
export function findDevenv(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean) as string[]) {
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
      for (const ed of ['Enterprise', 'Professional', 'Community', ...editions]) {
        const exe = path.join(vs, year, ed, 'Common7', 'IDE', 'devenv.exe');
        if (fs.existsSync(exe)) return exe;
      }
    }
  }
  return null;
}

/** VS Code: installed for you (no admin rights) or for everyone. */
export function findVsCode(env: NodeJS.ProcessEnv = process.env): string | null {
  const places = [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Microsoft VS Code', 'Code.exe')
  ].filter(Boolean) as string[];
  return places.find((p) => fs.existsSync(p)) ?? null;
}

/** The command that opens a file at a line: in the Visual Studio already open (devenv /edit), or VS Code (-g). */
export function editorCommand(which: 'vs' | 'code', exe: string, file: string, line?: number): { cmd: string; args: string[] } {
  if (which === 'code') return { cmd: exe, args: ['-g', line ? `${file}:${line}` : file] };
  return { cmd: exe, args: ['/edit', file, ...(line ? ['/command', `Edit.GoTo ${line}`] : [])] };
}

export function openInEditor(which: 'vs' | 'code', exe: string, file: string, line?: number): void {
  const { cmd, args } = editorCommand(which, exe, file, line);
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => undefined);
  child.unref();
}
