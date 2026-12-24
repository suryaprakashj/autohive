import fs from 'node:fs';
import path from 'node:path';

const newer = (a: string, b: string) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

/**
 * The Claude Code that comes with the Claude desktop app lives in
 * %APPDATA%\Claude\claude-code\<version>\<id>\claude.exe, and a new version folder appears
 * with each update. Returns the newest one, or null.
 */
export function newestDesktopClaude(appData = process.env.APPDATA ?? ''): string | null {
  const root = path.join(appData, 'Claude', 'claude-code');
  let best: { v: string; file: string } | null = null;
  let versions: string[] = [];
  try {
    versions = fs.readdirSync(root).filter((v) => /^\d+(\.\d+)*$/.test(v));
  } catch {
    return null;
  }
  for (const v of versions) {
    let ids: string[] = [];
    try {
      ids = fs.readdirSync(path.join(root, v));
    } catch {
      continue;
    }
    for (const id of ids) {
      const file = path.join(root, v, id, process.platform === 'win32' ? 'claude.exe' : 'claude');
      if (fs.existsSync(file) && (!best || newer(v, best.v))) best = { v, file };
    }
  }
  return best?.file ?? null;
}

/**
 * Which Claude Code to run. A plain command ("claude") is used as given. A full path inside the
 * desktop app's folder follows the app's updates to the newest version. With nothing set,
 * the desktop app's copy is used when there is one, otherwise the claude command.
 */
export function resolveClaude(configured: string, appData?: string): string {
  const c = configured.trim().replace(/^"|"$/g, '');
  if (c && !path.isAbsolute(c)) return c;
  const newest = newestDesktopClaude(appData);
  if (c && fs.existsSync(c) && !/[\\/]claude-code[\\/]/i.test(c)) return c;
  return newest ?? (c || 'claude');
}
