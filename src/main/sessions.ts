import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Claude Code keeps each conversation as a file: <config>/projects/<folder name>/<session id>.jsonl
 * (<config> is %USERPROFILE%\.claude, or CLAUDE_CONFIG_DIR). AutoHive copies that file before a
 * bee's turn, so an edited message or a redone step can carry on from the conversation as it was
 * then: the bee really forgets what came after, instead of being told to ignore it.
 */

function roots(env: NodeJS.ProcessEnv = process.env): string[] {
  const out = [env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude')].filter(Boolean) as string[];
  return [...new Set(out.map((r) => path.join(r, 'projects')))];
}

/** Where Claude Code keeps a conversation, or null if it has none (yet). */
export function findSessionFile(id: string, env?: NodeJS.ProcessEnv): string | null {
  if (!/^[0-9a-f-]{8,}$/i.test(id)) return null;
  for (const root of roots(env)) {
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const d of dirs) {
      const f = path.join(root, d, `${id}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  }
  return null;
}

/** Copy a conversation as it is now into dest (with where it came from). False when there is none. */
export function copySession(id: string, dest: string, env?: NodeJS.ProcessEnv): boolean {
  const f = findSessionFile(id, env);
  if (!f) return false;
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(f, dest);
    fs.writeFileSync(dest + '.from', path.dirname(f));
    return true;
  } catch {
    return false;
  }
}

/**
 * Put a copied conversation back as a new conversation with id newId (Claude Code carries on from
 * it with --resume newId). The copy's own session id is replaced in every line. False when it cannot.
 */
export function restoreSession(copy: string, oldId: string, newId: string): boolean {
  try {
    if (!fs.existsSync(copy) || !fs.existsSync(copy + '.from')) return false;
    const dir = fs.readFileSync(copy + '.from', 'utf8').trim();
    if (!dir || !fs.existsSync(dir)) return false;
    const text = fs.readFileSync(copy, 'utf8');
    const lines = text.split(/\r?\n/).map((l) => (l.includes(oldId) ? l.split(oldId).join(newId) : l));
    fs.writeFileSync(path.join(dir, `${newId}.jsonl`), lines.join('\n'));
    return true;
  } catch {
    return false;
  }
}

/** Keep only the newest copies of a task's conversations (they can be a few MB each). */
export function pruneCopies(dir: string, keep = 12): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const x of files.slice(keep)) {
      fs.rmSync(path.join(dir, x.f), { force: true });
      fs.rmSync(path.join(dir, x.f + '.from'), { force: true });
    }
  } catch {
    /* nothing to prune */
  }
}
