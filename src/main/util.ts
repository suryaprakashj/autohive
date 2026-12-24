import { spawn, SpawnOptions, ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';

export const isWin = process.platform === 'win32';

export const newId = (prefix = ''): string => prefix + randomBytes(6).toString('hex');
export const nowIso = (): string => new Date().toISOString();

/** Local calendar date, e.g. 2026-12-16 (never toISOString, which is UTC). */
export function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function slugify(text: string, words = 5): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter(Boolean)
    .slice(0, words)
    .join('-') || 'task';
}

/** Quote one argument for cmd.exe when we must run through a shell (claude.cmd, npm.cmd...). */
export function quoteWin(arg: string): string {
  if (arg === '') return '""';
  if (!/[\s"&|<>^()%!,;=]/.test(arg)) return arg;
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Run a command and collect its output. On Windows, commands go through cmd.exe so that
 * .cmd shims (npm, ng, claude installed by npm) work; arguments are quoted for it.
 */
export function run(cmd: string, args: string[], opts: SpawnOptions & { timeoutMs?: number; input?: string } = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawnCmd(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, opts.timeoutMs)
      : null;
    child.stdout?.on('data', (d) => (stdout += d.toString()));
    child.stderr?.on('data', (d) => (stderr += d.toString()));
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(e.message), timedOut });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
}

/**
 * The Git AutoHive uses: "git" from the PATH, or the one found where Git for Windows installs
 * (also without admin rights), or the one you set in Settings. Every "git" command goes through it.
 */
let gitBinary = 'git';
export const gitCmd = () => gitBinary;
export function setGitCmd(p: string): void {
  gitBinary = p || 'git';
}

export function spawnCmd(cmd: string, args: string[], opts: SpawnOptions): ChildProcess {
  if (cmd === 'git') cmd = gitBinary;
  if (isWin) {
    const line = [quoteWin(cmd), ...args.map(quoteWin)].join(' ');
    return spawn(line, [], { ...opts, shell: true, windowsHide: true });
  }
  return spawn(cmd, args, { ...opts, shell: false });
}

/** Stop a process and everything it started (bees run builds and tests as child processes). */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (isWin) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
