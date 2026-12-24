import fs from 'node:fs';
import readline from 'node:readline';
import type { LogErrorGroup, LogScan } from '../shared/types';

/**
 * Finds the errors in a log on this PC, without Claude: .NET exceptions and their stack traces,
 * ERROR / FATAL lines, and HTTP 5xx. Errors of the same kind in the same place are grouped, with the
 * lines around the first one. The file is read line by line, so a log of hundreds of MB is fine.
 */

const LEVEL = /(^|[\s[|(,;])(ERROR|FATAL|CRITICAL|ERR|FTL|CRIT|SEVERE)([\s\]|):,;-]|$)/;
const LEVEL_WORD = /\b(Error|Fatal|Exception)\b/;
const EXCEPTION = /\b((?:[A-Z][\w]*\.)*[A-Z]\w*(?:Exception|Error))\b(?:\s*\(0x[0-9a-fA-F]+\))?(?::|\s-\s|\s*$|\s+(?:was|occurred|thrown|at))/;
const FRAME = /^\s*at\s+([\w.`<>[\],+]+?)\.([\w<>`[\],]+)\s*\(.*?\)(?:\s+in\s+(.+?):line\s+(\d+))?\s*$/;
const HTTP5 = /\b(?:HTTP\/?\d?(?:\.\d)?\s+|status(?:\s*code)?[:=\s]+|StatusCode[:=\s]+|responded\s+)(5\d\d)\b/i;
const TIME = /(\d{4}-\d{2}-\d{2}[ T])?(\d{1,2}:\d{2}:\d{2})(?:[.,]\d+)?/;
/** Words that make an ERROR line not an error ("0 errors", "ErrorCount=0"). */
const NOT_ERROR = /\b0 errors?\b|errors?\s*[:=]\s*0\b|no errors?\b/i;

interface Open {
  key: string;
  type: string;
  place: string;
  time: string;
  line: number;
  sample: string[];
  frames: number;
}

/** The class a stack frame is in, without the namespace: "ReminderService". */
function classOf(full: string): string {
  const parts = full.replace(/`\d+/g, '').split('.').filter(Boolean);
  // "Namespace.Class.Method" was split already; the last part here is the class (or a nested <>c class).
  const cls = parts.filter((p) => !/^<.*>/.test(p)).at(-1) ?? parts.at(-1) ?? full;
  return cls.replace(/[<>]/g, '');
}

/** "10:42:17" from the line, or the last time seen before it. */
function timeOf(line: string): string | null {
  const m = TIME.exec(line);
  return m ? m[2].padStart(8, '0') : null;
}

/** Minutes from midnight, for "around 10:40". */
function minutes(t: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(t.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export async function scanLog(file: string, opts: { near?: string; maxGroups?: number } = {}): Promise<LogScan> {
  const groups = new Map<string, LogErrorGroup>();
  const before: string[] = [];
  let n = 0;
  let lastTime = '';
  // The error being read (its stack trace may follow on the next lines).
  const st: { open: Open | null } = { open: null };
  let errors = 0;
  const maxGroups = opts.maxGroups ?? 50;

  const close = () => {
    const o = st.open;
    if (!o) return;
    const g = groups.get(o.key);
    if (g) {
      g.count++;
      g.last = o.time || g.last;
    } else if (groups.size < maxGroups) {
      groups.set(o.key, { type: o.type, place: o.place, count: 1, first: o.time, last: o.time, line: o.line, sample: o.sample.join('\n').slice(0, 4000) });
    }
    st.open = null;
  };

  const start = (type: string, line: string, lineNo: number, place = '', key = type): Open => {
    close();
    errors++;
    // Context: the lines just before it, but not past a blank line or another error's stack trace.
    const ctx: string[] = [];
    for (const b of [...before].reverse().slice(0, 3)) {
      if (!b.trim() || /^\s+at\s/.test(b)) break;
      ctx.unshift(b);
    }
    st.open = { key, type, place, time: timeOf(line) ?? lastTime, line: lineNo, sample: [...ctx, line], frames: 0 };
    return st.open;
  };

  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const raw of rl) {
    n++;
    const line = raw.length > 2000 ? raw.slice(0, 2000) : raw;
    const t = timeOf(line);
    if (t) lastTime = t;
    const o = st.open;
    const frame = FRAME.exec(line);
    if (o && frame) {
      // A stack trace line: the first frame in your own code names the place.
      if (!o.place && !/^(System|Microsoft|Newtonsoft|Dapper|Castle|Autofac)\./.test(frame[1])) {
        o.place = classOf(frame[1]);
        o.key = `${o.type}@${o.place}`;
      }
      if (o.frames < 15) o.sample.push(line);
      o.frames++;
    } else {
      const ex = EXCEPTION.exec(line);
      const http = HTTP5.exec(line);
      const isLevel = LEVEL.test(line) && !NOT_ERROR.test(line);
      if (ex && (isLevel || LEVEL_WORD.test(line) || /^\s*(Unhandled|[\w.]+(Exception|Error):)/.test(line) || /Exception$/.test(ex[1]))) {
        // A new exception, or the "---> inner" one of the current one (kept in the outer group).
        const name = ex[1].split('.').at(-1)!;
        if (o && /--->|Inner ?Exception/i.test(line)) o.sample.push(line);
        else if (o && o.type === 'Error' && o.frames === 0 && o.line >= n - 2) {
          // "ERROR ... failed" then the exception on the next line: one error, named by the exception.
          o.type = name;
          o.key = name;
          o.place = '';
          o.sample.push(line);
        } else start(name, line, n);
      } else if (http) {
        const url = /\b(?:GET|POST|PUT|DELETE|PATCH)\s+(\S+)/.exec(line)?.[1]?.replace(/\?.*/, '').slice(0, 80) ?? '';
        start(`HTTP ${http[1]}`, line, n, url, `HTTP ${http[1]}@${url}`);
      } else if (isLevel) {
        // An error line with no exception name: grouped by its message without numbers and ids.
        const msg = line.replace(TIME, '').replace(LEVEL, ' ').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 90);
        start('Error', line, n, msg.slice(0, 60), `Error@${msg}`);
      } else if (o && o.frames === 0 && o.sample.length < 8 && line.trim() && !TIME.test(line.slice(0, 32))) {
        // The rest of the error's message (a new log entry starts with a time).
        o.sample.push(line);
      } else if (o && /^\s+at\s/.test(line)) {
        // A stack frame AutoHive cannot read: still part of the trace.
        if (o.frames < 15) o.sample.push(line);
        o.frames++;
      } else if (o) {
        close();
      }
    }
    before.push(line);
    if (before.length > 4) before.shift();
  }
  close();

  const near = opts.near ? minutes(opts.near) : null;
  const list = [...groups.values()];
  if (near !== null) {
    for (const g of list) {
      const a = minutes(g.first);
      const b = minutes(g.last);
      g.near = (a !== null && Math.abs(a - near) <= 30) || (b !== null && Math.abs(b - near) <= 30) || (a !== null && b !== null && a <= near && near <= b);
    }
  }
  list.sort((a, b) => Number(!!b.near) - Number(!!a.near) || a.line - b.line);
  const total = list.reduce((s, g) => s + g.count, 0);
  const firstErr = [...list].sort((a, b) => a.line - b.line)[0];
  const summary = !total
    ? 'No errors found automatically'
    : `${total} error${total === 1 ? '' : 's'}${list.length > 1 ? ` of ${list.length} kinds` : ''}${firstErr.first ? `, first at ${firstErr.first}` : ''}: ${firstErr.type}${firstErr.place ? ` in ${firstErr.place}` : ''}`;
  return { summary, lines: n, groups: list, recognised: errors > 0 };
}

/** The errors as a short Markdown file for the bees: they read this first, and the full log only if needed. */
export function errorsMarkdown(name: string, logPath: string, scan: LogScan, near?: string): string {
  const out = [`# Errors in ${name}`, '', `AutoHive scanned ${scan.lines.toLocaleString('en')} lines: ${scan.summary}.`, `Full log: ${logPath}`, ''];
  if (near) out.push(`The developer says the problem happened around ${near}: groups near that time are marked and listed first.`, '');
  if (!scan.groups.length) {
    out.push('No exceptions or ERROR lines were recognised. Read the log itself.');
    return out.join('\n');
  }
  out.push('Read these first. Open the full log only if they do not explain the bug, and then only around the given lines.', '');
  for (const g of scan.groups) {
    out.push(
      `## ${g.type}${g.place ? ` in ${g.place}` : ''}${g.near ? ' (near the time given)' : ''}`,
      `${g.count} time${g.count === 1 ? '' : 's'}${g.first ? `, first at ${g.first}` : ''}${g.last && g.last !== g.first ? `, last at ${g.last}` : ''}; first at line ${g.line} of the log.`,
      '```',
      g.sample,
      '```',
      ''
    );
  }
  return out.join('\n');
}

/** Does a file look like a log? (.log, or a .txt whose first lines have times and levels) */
export function looksLikeLog(name: string, head: string): boolean {
  if (/\.log(\.\d+)?$/i.test(name)) return true;
  if (!/\.(txt|out|trace)$/i.test(name)) return false;
  const lines = head.split(/\r?\n/).slice(0, 40);
  const timed = lines.filter((l) => TIME.test(l)).length;
  return timed >= Math.min(5, lines.length / 2) && lines.some((l) => LEVEL.test(l) || /\b(INFO|DEBUG|WARN|TRACE)\b/.test(l) || EXCEPTION.test(l));
}
