import fs from 'node:fs';
import path from 'node:path';
import type { FolderInfo } from '../shared/types';
import { run } from './util';
import { detectProfile } from './detect';
import type { Git } from './git';

/** A TFVC local workspace keeps a hidden $tf (or .tf) folder at its root, at or above the project folder. */
export function findTfvcRoot(folder: string): string | null {
  let d = path.resolve(folder);
  for (;;) {
    if (['$tf', '$TF', '.tf'].some((n) => fs.existsSync(path.join(d, n)))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

const unxml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const norm = (p: string) => path.win32.normalize(p).replace(/[\\/]+$/, '').toLowerCase();

/**
 * Visual Studio's own list of TFVC workspaces on this PC (local and server workspaces):
 * %LOCALAPPDATA%\Microsoft\Team Foundation\<version>\Cache\VersionControl.config.
 * Returns the workspace whose mapped folder holds this folder.
 */
export function findInWorkspaceCache(folder: string, env: NodeJS.ProcessEnv = process.env): { collection: string; workspace: string; mapped: string } | null {
  const root = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Microsoft', 'Team Foundation') : '';
  if (!root || !fs.existsSync(root)) return null;
  const target = norm(folder);
  let best: { collection: string; workspace: string; mapped: string } | null = null;
  for (const ver of fs.readdirSync(root)) {
    const file = path.join(root, ver, 'Cache', 'VersionControl.config');
    let xml = '';
    try {
      xml = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const server of xml.split(/<ServerInfo\b/i).slice(1)) {
      const uri = /\buri="([^"]*)"/i.exec(server)?.[1] ?? '';
      for (const ws of server.split(/<WorkspaceInfo\b/i).slice(1)) {
        const name = /\bname="([^"]*)"/i.exec(ws)?.[1] ?? '';
        for (const m of ws.matchAll(/<MappedPath\b[^>]*\bpath="([^"]*)"/gi)) {
          const mapped = norm(unxml(m[1]));
          if (mapped && (target === mapped || target.startsWith(mapped + '\\')) && (!best || mapped.length > best.mapped.length)) {
            best = { collection: unxml(uri), workspace: unxml(name), mapped };
          }
        }
      }
    }
  }
  return best;
}

/** Last check, with Visual Studio's tf.exe: is this folder mapped in any workspace? */
export async function tfMapped(folder: string, tfPath: string | null): Promise<boolean> {
  if (!tfPath) return false;
  const r = await run(tfPath, ['workfold', folder], { cwd: folder, timeoutMs: 20_000 });
  return r.code === 0 && /workspace\s*:/i.test(r.stdout);
}

/** Share of source files that are read-only: high in a TFVC server workspace, where files must be checked out first. */
export function readOnlyShare(folder: string, limit = 200): number {
  let seen = 0;
  let ro = 0;
  const walk = (dir: string, depth: number) => {
    if (seen >= limit || depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen >= limit) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!/^(bin|obj|node_modules|packages|\.git|\$tf|\.vs)$/i.test(e.name)) walk(full, depth + 1);
      } else if (/\.(cs|ts|js|html|css|scss|json|config|csproj|sql|xml)$/i.test(e.name)) {
        seen++;
        try {
          if (!(fs.statSync(full).mode & 0o200)) ro++;
        } catch {
          /* gone */
        }
      }
    }
  };
  walk(folder, 0);
  return seen ? ro / seen : 0;
}

export async function inspectFolder(folder: string, git: Git, tfPath: string | null = null): Promise<FolderInfo> {
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('That folder does not exist.');
  const profile = detectProfile(folder);
  if (await git.isRepo(folder)) {
    const branch = await git.git(folder, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '');
    return { vcs: 'git', profile, branch, warning: null };
  }
  const share = readOnlyShare(folder);
  let tfvc: FolderInfo['tfvc'];
  const root = findTfvcRoot(folder);
  const cached = findInWorkspaceCache(folder);
  if (cached) tfvc = { how: `TFVC workspace ${cached.workspace} (Visual Studio's workspace list)`, collection: cached.collection, workspace: cached.workspace };
  else if (root) tfvc = { how: `TFVC local workspace (found its $tf folder in ${root})` };
  else if (share > 0.5) tfvc = { how: 'TFVC server workspace (files are read-only)' };
  else if (await tfMapped(folder, tfPath)) tfvc = { how: 'TFVC workspace (mapped, according to tf.exe)' };
  if (tfvc) tfvc.server = share > 0.5;
  let warning: string | null = null;
  if (share > 0.5) {
    warning =
      'Most files here are read-only, which means a TFVC server workspace: files must be checked out before anyone can edit them, so the bees cannot change them. ' +
      'In Visual Studio, switch this workspace to Local (Source Control Explorer → Workspaces → Edit → Advanced → Location: Local), then add the project again.';
  } else if (!tfvc) {
    warning =
      "AutoHive could not find a Git repository or a TFVC workspace for this folder. If it is a TFVC workspace, tick \"This is a TFVC workspace\" below so Sync uses Visual Studio's tf.exe. The bees can work in it either way.";
  }
  return { vcs: tfvc ? 'tfvc' : 'folder', profile, branch: '', warning, tfvc };
}
