import fs from 'node:fs';
import path from 'node:path';
import type { ChangeTracker } from './changes';
import { mergeFile } from './merge';

/**
 * Who changed what in a folder the bees work in directly.
 *
 * The bees only change files through Claude Code's file tools (their shell is limited to the
 * project's build, test and lint commands). So a file is the bees' when a bee wrote it. Any other
 * change in the folder (your own edits in Visual Studio, Get Latest, a teammate's check-in you
 * pulled) moves into the task's starting point, so it never shows up as the bees' work.
 */

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** Shell commands that may rewrite source files (formatters, lint --fix). */
const REWRITES = /\bformat\b|--fix\b|--write\b|prettier/i;

export const fileKey = (f: string) => (process.platform === 'win32' ? f.toLowerCase() : f);

/** Path of a tool's file, relative to the folder, with forward slashes; null when outside it. */
export function relativeTo(folder: string, file: string): string | null {
  const abs = path.isAbsolute(file) || /^[a-zA-Z]:[\\/]/.test(file) ? file : path.join(folder, file);
  const rel = path.relative(folder, abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) return null;
  return rel;
}

/**
 * The files a bee wrote, from its tool calls. null: count every change made during the run as
 * the bees' (the runner could not report tool calls, or a command may have rewritten files).
 */
export function touchedFiles(tools: { name: string; input: Record<string, unknown> }[] | undefined, folder: string): Set<string> | null {
  if (!tools) return null;
  const out = new Set<string>();
  for (const t of tools) {
    if (t.name === 'Bash' && typeof t.input.command === 'string' && REWRITES.test(t.input.command)) return null;
    if (!FILE_TOOLS.has(t.name)) continue;
    const f = (t.input.file_path ?? t.input.notebook_path ?? t.input.path) as unknown;
    if (typeof f !== 'string') continue;
    const rel = relativeTo(folder, f);
    if (rel) out.add(fileKey(rel));
  }
  return out;
}

/** Files the bees wrote in earlier runs, read back from the run logs (for tasks started before AutoHive tracked this). */
export function touchedFromLogs(logFiles: string[], folder: string): Set<string> | null {
  const out = new Set<string>();
  let any = false;
  for (const file of logFiles) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    any = true;
    const tools: { name: string; input: Record<string, unknown> }[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('tool_use')) continue;
      try {
        const m = JSON.parse(line);
        for (const c of m?.message?.content ?? []) if (c?.type === 'tool_use' && c.name) tools.push({ name: c.name, input: c.input ?? {} });
      } catch {
        /* not a JSON line */
      }
    }
    const t = touchedFiles(tools, folder);
    if (t === null) return null;
    for (const f of t) out.add(f);
  }
  return any ? out : null;
}

export interface Ownership {
  base: string;
  last: string;
  beeFiles: string[];
  /** How many outside changes were moved into the starting point. */
  moved: number;
}

/**
 * Look at the folder now. Changes since the last look are the bees' if `touched` says so (null: all
 * of them). The rest move into the starting point: a file the bees never changed takes the new
 * version; a file they did change takes the other person's edit merged in, line by line.
 */
export async function settle(t: ChangeTracker, state: { base: string; last?: string; beeFiles?: string[] }, touched: Set<string> | null, label: string): Promise<Ownership> {
  const now = await t.snapshot(`AutoHive looked at the folder (${label})`);
  const from = state.last ?? state.base;
  const bee = new Map((state.beeFiles ?? []).map((f) => [fileKey(f), f]));
  const changed = (await t.list(from, now)).map((f) => f.path);
  const updates = new Map<string, Buffer | null>();
  for (const f of changed) {
    const k = fileKey(f);
    if (touched === null || touched.has(k)) {
      bee.set(k, f);
      continue;
    }
    const nowData = await t.blob(now, f);
    if (!bee.has(k)) {
      updates.set(f, nowData);
      continue;
    }
    // Someone else edited a file the bees changed: keep the bees' part out of the starting point.
    const [baseData, fromData] = [await t.blob(state.base, f), await t.blob(from, f)];
    if (baseData && fromData && nowData && !baseData.subarray(0, 8000).includes(0) && !nowData.subarray(0, 8000).includes(0)) {
      const m = await mergeFile(nowData, fromData, baseData).catch(() => null);
      if (m && m.conflicts === 0) updates.set(f, m.out);
      // On a conflict the edit stays visible with the bees' changes, rather than guessing.
    } else if (baseData && fromData && baseData.equals(fromData)) {
      updates.set(f, nowData); // the bees' change there was already undone
    }
  }
  const base = updates.size ? await t.commitWith(state.base, updates, `Task start point, with ${updates.size} outside change${updates.size === 1 ? '' : 's'} (${label})`) : state.base;
  return { base, last: now, beeFiles: [...bee.values()].sort(), moved: updates.size };
}
