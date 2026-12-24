import fs from 'node:fs';
import path from 'node:path';
import { run } from './util';

/**
 * TFVC helpers for the bees' changes. None of these check anything in.
 * - Server workspace: files are read-only until checked out. A Claude Code hook checks out each
 *   file just before a bee edits it, so it shows in Pending Changes as your own edit would.
 * - New files: added as pending adds (server workspaces, and before shelving).
 * - Shelve: parks the changes on the server under your name; your folder stays as it is.
 */

/** The PowerShell the hook runs: read Claude Code's tool call from stdin, check out the file if it is read-only. */
export function checkoutHookScript(tfPath: string): string {
  const tf = tfPath.replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$j = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    '$f = $j.tool_input.file_path',
    "if ($f -and (Test-Path -LiteralPath $f)) { $i = Get-Item -LiteralPath $f; if ($i.IsReadOnly) { & '" + tf + "' checkout \"$f\" /noprompt | Out-Null } }",
    'exit 0'
  ].join('\n');
}

/**
 * Claude Code settings (passed with --settings) that run the check-out hook before Edit and Write.
 * The script goes as -EncodedCommand, so no shell quoting can break it, whichever shell runs hooks.
 */
export function checkoutHookSettings(tfPath: string): string {
  const encoded = Buffer.from(checkoutHookScript(tfPath), 'utf16le').toString('base64');
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}`, timeout: 60 }] }]
    }
  });
}

/**
 * The PowerShell that keeps other projects read only: an edit to a file outside the folders the bee
 * may change is refused (exit code 2 tells Claude Code to block the edit and shows the bee why).
 */
export function guardHookScript(writeRoots: string[]): string {
  const roots = writeRoots.map((r) => "'" + r.replace(/[\\/]+$/, '').replace(/'/g, "''") + "'").join(', ');
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$j = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    '$f = $j.tool_input.file_path',
    'if (-not $f) { $f = $j.tool_input.notebook_path }',
    'if (-not $f) { exit 0 }',
    'try { $full = [System.IO.Path]::GetFullPath($f).ToLowerInvariant() } catch { exit 0 }',
    `$roots = @(${roots})`,
    "foreach ($r in $roots) { $x = [System.IO.Path]::GetFullPath($r).ToLowerInvariant().TrimEnd('\\') + '\\'; if ($full.StartsWith($x) -or ($full + '\\') -eq $x) { exit 0 } }",
    "[Console]::Error.WriteLine('AutoHive: ' + $f + ' is in another project, which is read only. Change files only in this task''s project folder.')",
    'exit 2'
  ].join('\n');
}

const encode = (script: string) => `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;

/**
 * Hooks for one bee run, passed with --settings: check out files first (server workspace), and keep
 * other projects read only (when the bee can read other projects). Null when neither is needed.
 */
export function beeHookSettings(o: { tfPath?: string | null; writeRoots?: string[] }): string | undefined {
  const hooks: { type: 'command'; command: string; timeout: number }[] = [];
  if (o.writeRoots?.length) hooks.push({ type: 'command', command: encode(guardHookScript(o.writeRoots)), timeout: 30 });
  if (o.tfPath) hooks.push({ type: 'command', command: encode(checkoutHookScript(o.tfPath)), timeout: 60 });
  if (!hooks.length) return undefined;
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks }] } });
}

const quoteList = (files: string[]) => files.map((f) => f.replace(/\//g, '\\'));

/** Pending adds for new files (relative paths), in batches so the command line stays short. */
export async function tfAdd(tfPath: string, folder: string, files: string[]): Promise<{ ok: boolean; message: string }> {
  const existing = files.filter((f) => fs.existsSync(path.join(folder, f)));
  if (!existing.length) return { ok: true, message: 'Nothing to add.' };
  const out: string[] = [];
  for (let i = 0; i < existing.length; i += 40) {
    const r = await run(tfPath, ['add', ...quoteList(existing.slice(i, i + 40)), '/noprompt'], { cwd: folder, timeoutMs: 120_000 });
    out.push((r.stdout + r.stderr).trim());
    // tf add says so when a file is already pending: that's fine.
    if (r.code !== 0 && !/already has pending changes|is already/i.test(r.stdout + r.stderr)) return { ok: false, message: out.join('\n').slice(0, 600) };
  }
  return { ok: true, message: `Added ${existing.length} new file${existing.length === 1 ? '' : 's'} as pending adds.` };
}

/** Check out files for edit (relative paths), so a server workspace lets the bees change them. Nothing is checked in. */
export async function tfCheckout(tfPath: string, folder: string, files: string[]): Promise<{ ok: boolean; message: string }> {
  const existing = files.filter((f) => fs.existsSync(path.join(folder, f)));
  if (!existing.length) return { ok: false, message: 'Those files are no longer in the folder.' };
  const out: string[] = [];
  for (let i = 0; i < existing.length; i += 40) {
    const r = await run(tfPath, ['checkout', ...quoteList(existing.slice(i, i + 40)), '/noprompt'], { cwd: folder, timeoutMs: 180_000 });
    out.push((r.stdout + r.stderr).trim());
    if (r.code !== 0 && !/already (has pending changes|checked out)/i.test(r.stdout + r.stderr)) return { ok: false, message: out.join('\n').slice(0, 600) || `tf checkout stopped with code ${r.code}.` };
  }
  return { ok: true, message: `Checked out ${existing.length} file${existing.length === 1 ? '' : 's'} for edit. Nothing was checked in.` };
}

/** Shelve the given files (relative paths). Pending changes stay in the folder. */
export async function tfShelve(tfPath: string, folder: string, name: string, comment: string, files: string[]): Promise<{ ok: boolean; message: string }> {
  const args = ['shelve', name, `/comment:${comment || name}`, '/replace', '/noprompt', ...quoteList(files)];
  const r = await run(tfPath, args, { cwd: folder, timeoutMs: 300_000 });
  const text = (r.stdout + '\n' + r.stderr).trim();
  if (r.code !== 0) return { ok: false, message: text.slice(0, 800) || `tf shelve stopped with code ${r.code}.` };
  return { ok: true, message: `Shelveset "${name}" created with ${files.length} file${files.length === 1 ? '' : 's'}. Your folder is unchanged; nothing was checked in.` };
}

/** Words that look like code names (procedures, classes, files): the clues for finding related tasks. */
export function codeWords(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g)) {
    const w = m[0];
    if (w.length < 6) continue;
    const codey = /_/.test(w) || /\.[a-z]{2,4}$/i.test(w) || /[a-z][A-Z]/.test(w) || /^[A-Z]{2,}[a-z]/.test(w);
    if (codey) out.add(w.toLowerCase());
  }
  return [...out].slice(0, 40);
}
