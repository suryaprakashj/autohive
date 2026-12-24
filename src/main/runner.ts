import fs from 'node:fs';
import { killTree, run, spawnCmd } from './util';

export interface BeeRunOptions {
  claude: string;
  cwd: string;
  prompt: string;
  model: string;
  allowedTools: string[];
  addDirs: string[];
  timeoutMs: number;
  logFile: string;
  signal: AbortSignal;
  onActivity: (text: string) => void;
  /** Extra Claude Code settings as JSON (hooks), passed with --settings. */
  settings?: string;
  /**
   * Keep one Claude Code conversation for this bee in this task: start it with this id, or carry it
   * on (resume), so the bee remembers what it read and what was said. Without it, every run is fresh.
   */
  session?: { id: string; resume: boolean };
  /**
   * Stop the run when its estimated Claude usage reaches this many dollars (what is left of the
   * task's or the day's limit). Without it, one step could run far past the limit.
   */
  maxCostUsd?: number;
  /** Dollars per million tokens, for the estimate: input and output. Cache writes count 1.25x input, cache reads 0.1x. */
  price?: { input: number; output: number };
}

export interface BeeRunResult {
  text: string;
  isError: boolean;
  costUsd: number;
  timedOut: boolean;
  stopped: boolean;
  /** Every tool call the bee made, in order. Leave out only if the runner cannot tell. */
  tools?: { name: string; input: Record<string, unknown> }[];
  /** Carrying on a conversation failed because Claude Code no longer has it: start a new one. */
  sessionMissing?: boolean;
  /** The same tool was refused twice (AutoHive's permissions): the run was stopped early. */
  refused?: { tool: string; detail: string };
  /** Files an edit could not write because they are read-only (a TFVC server workspace). */
  readOnly?: string[];
  /** The run broke while the PC slept (network gone, process stopped): not the bee's fault. */
  interrupted?: boolean;
  /** Stopped by AutoHive because its estimated usage reached maxCostUsd. */
  overBudget?: boolean;
  /** AutoHive's own estimate from the tokens Claude Code reported. */
  estimatedUsd?: number;
}

/** Starting prices per million tokens (input, output) by model family; AutoHive corrects them from real totals. */
export const BASE_PRICES: Record<'opus' | 'sonnet' | 'haiku', { input: number; output: number }> = {
  opus: { input: 15, output: 75 },
  sonnet: { input: 3, output: 15 },
  haiku: { input: 1, output: 5 }
};
export const modelFamily = (model: string): 'opus' | 'sonnet' | 'haiku' => (/haiku/i.test(model) ? 'haiku' : /sonnet/i.test(model) ? 'sonnet' : 'opus');

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}
/** The dollars a set of messages' tokens come to at a price. */
export function estimateUsd(usages: Iterable<Usage>, price: { input: number; output: number }): number {
  let usd = 0;
  for (const u of usages)
    usd += ((u.input_tokens ?? 0) + 1.25 * (u.cache_creation_input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0)) * (price.input / 1e6) + (u.output_tokens ?? 0) * (price.output / 1e6);
  return usd;
}

/**
 * Sleep and wake: time the PC sleeps does not count towards a bee's time limit, and a run that
 * breaks during sleep is reported as interrupted. The main process calls these from powerMonitor.
 */
const sleepState = { total: 0, since: 0, count: 0 };
export function noteSuspend(): void {
  if (!sleepState.since) sleepState.since = Date.now();
  sleepState.count++;
}
export function noteResume(): void {
  if (sleepState.since) sleepState.total += Date.now() - sleepState.since;
  sleepState.since = 0;
}
const sleptMs = () => sleepState.total + (sleepState.since ? Date.now() - sleepState.since : 0);

/** A tool use refused by Claude Code's permissions (not allowed for this bee). */
export const isRefusal = (text: string) => /haven't granted|has been denied|permission to use|not allowed|requires approval|was blocked|permission denied by/i.test(text);
/** An edit that failed because the file is read-only. */
export const isReadOnlyError = (text: string) => /\bEPERM\b|\bEACCES\b|read-only|readonly|access (to the path .* )?is denied|operation not permitted/i.test(text);

/** Claude Code's answer when the conversation to carry on is gone. */
export const isMissingSession = (text: string) => /no conversation found|session .*not found|could not (find|resume) session/i.test(text);

export interface BeeRunner {
  run(o: BeeRunOptions): Promise<BeeRunResult>;
}

/** Short, plain description of what a bee is doing, from a Claude Code tool call. */
export function describeTool(name: string, input: Record<string, unknown>): string {
  const file = (k: string) => String(input[k] ?? '').split(/[\\/]/).slice(-2).join('/');
  switch (name) {
    case 'Read':
      return `Reading ${file('file_path')}`;
    case 'Edit':
    case 'MultiEdit':
      return `Editing ${file('file_path')}`;
    case 'Write':
      return `Writing ${file('file_path')}`;
    case 'Grep':
      return `Searching for "${String(input.pattern ?? '').slice(0, 40)}"`;
    case 'Glob':
      return `Looking for ${String(input.pattern ?? '')}`;
    case 'Bash':
      return `Running ${String(input.command ?? '').slice(0, 70)}`;
    default:
      return `Using ${name}`;
  }
}

/**
 * Runs one bee through the Claude Code already installed on the PC, in print (headless) mode.
 * The prompt goes in on stdin; progress comes back as one JSON message per line.
 */
export class ClaudeRunner implements BeeRunner {
  async run(o: BeeRunOptions): Promise<BeeRunResult> {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--model', o.model,
      '--permission-mode', 'dontAsk',
      ...(o.session ? (o.session.resume ? ['--resume', o.session.id] : ['--session-id', o.session.id]) : ['--no-session-persistence']),
      '--allowedTools', o.allowedTools.join(','),
      ...o.addDirs.flatMap((d) => ['--add-dir', d]),
      ...(o.settings ? ['--settings', o.settings] : [])
    ];
    const log = fs.createWriteStream(o.logFile, { flags: 'a' });
    log.write(JSON.stringify({ autohive: 'start', at: new Date().toISOString(), args }) + '\n');

    return new Promise((resolve) => {
      const child = spawnCmd(o.claude, args, { cwd: o.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
      let buffer = '';
      let finalText = '';
      let lastAssistantText = '';
      const tools: { name: string; input: Record<string, unknown> }[] = [];
      let isError = false;
      let costUsd = 0;
      let timedOut = false;
      let stopped = false;
      let stderr = '';
      const toolNames = new Map<string, { name: string; input: Record<string, unknown> }>();
      const refusals = new Map<string, number>();
      let refused: { tool: string; detail: string } | undefined;
      const readOnly = new Set<string>();
      let readOnlyHits = 0;
      // Tokens per message (Claude Code repeats a message for each of its parts: the last one counts).
      const usage = new Map<string, Usage>();
      const price = o.price ?? BASE_PRICES[modelFamily(o.model)];
      let estimated = 0;
      let overBudget = false;
      const started = Date.now();
      const sleepAtStart = sleptMs();
      const sleepCountAtStart = sleepState.count;

      // The time limit counts only time awake.
      const timer = setInterval(() => {
        if (sleepState.since) return;
        if (Date.now() - started - (sleptMs() - sleepAtStart) > o.timeoutMs) {
          timedOut = true;
          killTree(child);
        }
      }, Math.min(5000, Math.max(50, o.timeoutMs / 4)));
      const onAbort = () => {
        stopped = true;
        killTree(child);
      };
      o.signal.addEventListener('abort', onAbort, { once: true });

      const handle = (line: string) => {
        if (!line.trim()) return;
        log.write(line + '\n');
        let m: Record<string, unknown>;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (m.type === 'assistant') {
          const msg = m.message as { id?: string; usage?: Usage } | undefined;
          if (msg?.usage) {
            usage.set(msg.id ?? `m${usage.size}`, msg.usage);
            estimated = estimateUsd(usage.values(), price);
            if (o.maxCostUsd !== undefined && estimated >= o.maxCostUsd && !overBudget) {
              // The limit is reached in the middle of the step: stop now, not after it.
              overBudget = true;
              killTree(child);
            }
          }
          const content = ((m.message as { content?: unknown[] })?.content ?? []) as { type: string; text?: string; name?: string; input?: Record<string, unknown> }[];
          for (const c of content) {
            if (c.type === 'tool_use' && c.name) {
              tools.push({ name: c.name, input: c.input ?? {} });
              if ((c as { id?: string }).id) toolNames.set((c as { id?: string }).id!, { name: c.name, input: c.input ?? {} });
              o.onActivity(describeTool(c.name, c.input ?? {}));
            }
            if (c.type === 'text' && c.text) lastAssistantText = c.text;
          }
        } else if (m.type === 'user') {
          // Tool results: notice refusals and read-only files, so a bee cannot loop on them.
          const content = ((m.message as { content?: unknown[] })?.content ?? []) as { type: string; is_error?: boolean; tool_use_id?: string; content?: unknown }[];
          for (const c of content) {
            if (c.type !== 'tool_result' || !c.is_error) continue;
            const text = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? (c.content as { text?: string }[]).map((x) => x.text ?? '').join(' ') : '';
            const use = c.tool_use_id ? toolNames.get(c.tool_use_id) : undefined;
            const name = use?.name ?? 'a tool';
            const file = String(use?.input.file_path ?? use?.input.notebook_path ?? '');
            if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name) && file && isReadOnlyError(text)) {
              readOnly.add(file);
              if (++readOnlyHits >= 2 && !refused) killTree(child);
            } else if (isRefusal(text)) {
              const n = (refusals.get(name) ?? 0) + 1;
              refusals.set(name, n);
              if (n >= 2 && !refused) {
                refused = { tool: name, detail: text.slice(0, 300) };
                killTree(child);
              }
            }
          }
        } else if (m.type === 'result') {
          finalText = typeof m.result === 'string' ? m.result : lastAssistantText;
          isError = m.is_error === true;
          costUsd = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : 0;
        }
      };

      child.stdout?.on('data', (d) => {
        buffer += d.toString();
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          handle(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      });
      child.stderr?.on('data', (d) => (stderr += d.toString()));
      const finish = (code: number | null, err?: string) => {
        clearInterval(timer);
        o.signal.removeEventListener('abort', onAbort);
        if (buffer) handle(buffer);
        log.end(JSON.stringify({ autohive: 'end', code, stderr: stderr.slice(-2000), err }) + '\n');
        if (!finalText && (code !== 0 || err)) {
          isError = true;
          finalText = err ?? (stderr.trim() || lastAssistantText || `Claude Code exited with code ${code}.`);
        }
        const text = finalText || lastAssistantText;
        // A run that was stopped never gets Claude Code's total: count the estimate, so the usage is not lost.
        if (!costUsd && estimated) costUsd = estimated;
        const sessionMissing = !!o.session?.resume && isError && isMissingSession(text + ' ' + stderr);
        // Broke while the PC slept (or right after): AutoHive's fault of timing, not the bee's.
        const interrupted = !stopped && !refused && !overBudget && (isError || timedOut) && (sleepState.count !== sleepCountAtStart || !!sleepState.since);
        resolve({ text, isError, costUsd, timedOut, stopped, tools, sessionMissing, refused, readOnly: readOnly.size ? [...readOnly] : undefined, interrupted: interrupted || undefined, overBudget: overBudget || undefined, estimatedUsd: estimated || undefined });
      };
      child.on('error', (e) => finish(-1, `Could not start Claude Code (${o.claude}): ${e.message}`));
      child.on('close', (code) => finish(code));
      child.stdin?.end(o.prompt);
    });
  }
}

/** Is Claude Code installed? Returns its version line. */
export async function claudeVersion(claude: string): Promise<string | null> {
  const r = await run(claude, ['--version'], { timeoutMs: 30_000 });
  return r.code === 0 ? r.stdout.trim().split(/\r?\n/)[0] : null;
}

/** A tiny real run, to confirm the login works. Costs a fraction of a cent. */
export async function claudeSmokeTest(claude: string): Promise<{ ok: boolean; message: string }> {
  const r = await run(claude, ['-p', '--output-format', 'json', '--model', 'haiku', '--no-session-persistence'], {
    input: 'Reply with the single word OK.',
    timeoutMs: 120_000
  });
  try {
    const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() ?? '{}');
    if (j.is_error) return { ok: false, message: String(j.result ?? 'Claude Code answered with an error.') };
    return { ok: true, message: 'Claude Code answered. The bees can use it.' };
  } catch {
    return { ok: false, message: (r.stderr || r.stdout || 'No answer from Claude Code.').trim().slice(0, 400) };
  }
}
