import fs from 'node:fs';
import path from 'node:path';
import type { ConfigCompare, ConfigDiffRow } from '../shared/types';

/**
 * Compares a config from another environment (QA, UAT, Pre-prod, PROD) with the project's DEV
 * config, on this PC, without Claude. Settings are flattened to names ("appSettings › Timeout",
 * "Logging:LogLevel:Default"); only those that differ are listed. Secrets never show: passwords,
 * keys, tokens and connection string credentials appear only as "different" or "same".
 */

export const ENVS = ['QA', 'UAT', 'Pre-prod', 'PROD', 'Other'];

/** Is it a config file? web.config, app.config, *.config, appsettings*.json. */
export function isConfigFile(name: string): boolean {
  return /\.config$/i.test(name) || /^appsettings([.\-][\w-]+)?\.json$/i.test(path.basename(name)) || /\.settings\.json$/i.test(name);
}

/** The environment a file name says it is from, or null. */
export function envFromName(name: string): string | null {
  const n = path.basename(name).toLowerCase();
  if (/(pre[-_.]?prod|preprod|staging|stage)\b/.test(n)) return 'Pre-prod';
  if (/(^|[^a-z])(prod|production|live)([^a-z]|$)/.test(n)) return 'PROD';
  if (/(^|[^a-z])uat([^a-z]|$)/.test(n)) return 'UAT';
  if (/(^|[^a-z])(qa|test|sit)([^a-z]|$)/.test(n)) return 'QA';
  if (/(^|[^a-z])(dev|development|local)([^a-z]|$)/.test(n)) return 'DEV';
  return null;
}

const SECRET_NAME = /(pass(word)?|pwd|secret|token|api[-_]?key|apikey|access[-_]?key|private[-_]?key|client[-_]?secret|credential|sas|signature|connectionstring|encryption|salt|cert(ificate)?[-_]?(password|key))/i;
const CS_SECRET = /^(password|pwd|user id|uid|user|username|accountkey|sharedaccesskey|sharedaccesskeyname|client secret)$/i;

/** A connection string's parts; credentials are marked secret, the server and database are not. */
function connParts(cs: string): [string, string, boolean][] {
  const out: [string, string, boolean][] = [];
  for (const part of cs.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out.push([k, v, CS_SECRET.test(k)]);
  }
  return out;
}

type Flat = Map<string, { value: string; secret: boolean }>;

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? '') : null;
};
const xmlDecode = (v: string) => v.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * XML configs (web.config, app.config): appSettings and connectionStrings by key/name, WCF client
 * endpoints and bindings by name, and the attributes of other settings elements (httpRuntime,
 * sessionState, customErrors, compilation...). Elements are named by their path, and by their
 * key or name attribute when they have one.
 */
export function flattenXml(text: string): { flat: Flat; transform: boolean } {
  const flat: Flat = new Map();
  const transform = /xmlns:xdt=/.test(text);
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const stack: string[] = [];
  const put = (key: string, value: string, secret: boolean) => flat.set(key, { value: xmlDecode(value), secret });
  for (const m of clean.matchAll(/<(\/?)([\w.:-]+)([^>]*?)(\/?)>/g)) {
    const [, closing, name, rest, self] = m;
    if (name.startsWith('?') || name.startsWith('!')) continue;
    if (closing) {
      const at = stack.lastIndexOf(name);
      if (at >= 0) stack.length = at;
      continue;
    }
    const parent = stack.at(-1) ?? '';
    const tag = ` ${rest}`;
    const id = attr(tag, 'key') ?? attr(tag, 'name') ?? attr(tag, 'contract');
    const where = [...stack.filter((s) => s !== 'configuration' && s !== 'system.web' && s !== 'system.serviceModel' && s !== 'system.webServer'), name].join(' › ');
    if (parent === 'appSettings' && name === 'add' && id !== null) {
      const v = attr(tag, 'value') ?? '';
      put(`appSettings › ${id}`, v, SECRET_NAME.test(id));
    } else if (parent === 'connectionStrings' && name === 'add' && id !== null) {
      const cs = attr(tag, 'connectionString') ?? '';
      const parts = connParts(xmlDecode(cs));
      if (parts.length) for (const [k, v, sec] of parts) put(`connectionStrings › ${id} › ${k}`, v, sec);
      else put(`connectionStrings › ${id}`, cs, true);
    } else {
      // Other elements: each attribute (but the one naming it), e.g. "client › endpoint[TaskTrackApi] › address".
      const label = id !== null ? `${where}[${id}]` : where;
      for (const a of rest.matchAll(/\s([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
        const an = a[1];
        if (['key', 'name', 'xmlns', 'contract'].includes(an) || an.startsWith('xmlns') || an.startsWith('xdt:')) continue;
        put(`${label} › ${an}`, a[3] ?? a[4] ?? '', SECRET_NAME.test(an) || SECRET_NAME.test(id ?? ''));
      }
    }
    if (!self && !/\/\s*$/.test(rest)) stack.push(name);
  }
  return { flat, transform };
}

/** JSON configs (appsettings.json): every value by its path, "Logging:LogLevel:Default". */
export function flattenJson(text: string): Flat {
  const flat: Flat = new Map();
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, ''));
  } catch {
    return flat;
  }
  const walk = (v: unknown, keyPath: string[], secret: boolean) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, [...keyPath, k], secret || SECRET_NAME.test(k));
      return;
    }
    const key = keyPath.join(':');
    if (keyPath[0]?.toLowerCase() === 'connectionstrings' && typeof v === 'string') {
      const parts = connParts(v);
      if (parts.length > 1) {
        for (const [k, x, sec] of parts) flat.set(`${key} › ${k}`, { value: x, secret: sec });
        return;
      }
      flat.set(key, { value: v, secret: true });
      return;
    }
    flat.set(key, { value: Array.isArray(v) ? JSON.stringify(v) : String(v), secret });
  };
  walk(data, [], false);
  return flat;
}

export function flattenConfig(file: string): { flat: Flat; transform: boolean } {
  const text = fs.readFileSync(file, 'utf8');
  if (/\.json$/i.test(file)) return { flat: flattenJson(text), transform: false };
  return flattenXml(text);
}

/** Two configs side by side: the settings that differ, are missing on one side, or extra. */
export function compareFlat(a: Flat, b: Flat, partial: boolean): ConfigDiffRow[] {
  const rows: ConfigDiffRow[] = [];
  const same = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase();
  for (const [k, va] of a) {
    const vb = b.get(k);
    const secret = va.secret || !!vb?.secret;
    if (!vb) rows.push({ key: k, kind: 'extra', a: secret ? '(hidden)' : va.value, b: null, secret });
    else if (!same(va.value, vb.value)) rows.push({ key: k, kind: 'changed', a: secret ? '(hidden)' : va.value, b: secret ? '(hidden)' : vb.value, secret });
  }
  if (!partial) for (const [k, vb] of b) if (!a.has(k)) rows.push({ key: k, kind: 'missing', a: null, b: vb.secret ? '(hidden)' : vb.value, secret: vb.secret });
  const order = { changed: 0, extra: 1, missing: 2 };
  return rows.sort((x, y) => order[x.kind] - order[y.kind] || x.key.localeCompare(y.key));
}

const SKIP = new Set(['bin', 'obj', 'node_modules', '.git', '.vs', 'packages', 'dist', 'TestResults', '$tf']);

/** The project's DEV configs of the same kind as the attached one (web.config for web.UAT.config...). */
export function devConfigsFor(repo: string, attachedName: string, limit = 60): string[] {
  const base = path.basename(attachedName).toLowerCase();
  const json = /\.json$/.test(base);
  const want = json ? (n: string) => /^appsettings(\.development)?\.json$/i.test(n) : base.startsWith('app') ? (n: string) => /^app\.config$/i.test(n) : (n: string) => /^web\.config$/i.test(n) || /^app\.config$/i.test(n);
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || out.length >= limit) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1);
      } else if (want(e.name)) out.push(path.join(dir, e.name));
    }
  };
  walk(repo, 0);
  return out;
}

/** The DEV side for a JSON config: appsettings.json with appsettings.Development.json over it. */
function devFlat(file: string): Flat {
  if (/appsettings\.json$/i.test(file)) {
    const flat = flattenConfig(file).flat;
    const dev = path.join(path.dirname(file), 'appsettings.Development.json');
    if (fs.existsSync(dev)) for (const [k, v] of flattenConfig(dev).flat) flat.set(k, v);
    return flat;
  }
  return flattenConfig(file).flat;
}

/** Of several DEV configs (a solution has many web.config files), the one sharing most settings. */
export function bestMatch(candidates: string[], other: Flat): { file: string; flat: Flat } | null {
  let best: { file: string; flat: Flat; score: number } | null = null;
  const seen = new Set<string>();
  for (const f of candidates) {
    const key = /appsettings\.development\.json$/i.test(f) ? path.join(path.dirname(f), 'appsettings.json') : f;
    if (seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    let flat: Flat;
    try {
      flat = devFlat(fs.existsSync(key) ? key : f);
    } catch {
      continue;
    }
    let score = 0;
    for (const k of other.keys()) if (flat.has(k)) score++;
    if (!best || score > best.score) best = { file: fs.existsSync(key) ? key : f, flat, score };
  }
  return best && best.score > 0 ? { file: best.file, flat: best.flat } : null;
}

/** A Markdown summary of the differences for the bees (secrets already hidden). */
export function compareMarkdown(list: ConfigCompare[]): string {
  const out = ['# Config differences', '', 'AutoHive compared the config files the developer attached (from other environments) with the DEV config in the project. Secrets are hidden: they show only as different or the same.', 'The code is the same in every environment, so for a bug seen only in one environment, look at these differences first.', ''];
  for (const c of list) {
    out.push(`## ${c.a} (${c.fileA}) compared with ${c.b} (${c.fileB})${c.partial ? ' — the attached file only changes some settings (a config transform)' : ''}`, '');
    if (!c.rows.length) {
      out.push('No differences.', '');
      continue;
    }
    out.push(`| Setting | ${c.a} | ${c.b} |`, '|---|---|---|');
    for (const r of c.rows.slice(0, 200)) {
      const show = (v: string | null) => (v === null ? '(not set)' : v === '(hidden)' ? '(hidden)' : `\`${v.replace(/\|/g, '\\|').slice(0, 200)}\``);
      out.push(`| ${r.key.replace(/\|/g, '\\|')} | ${r.secret && r.kind === 'changed' ? 'different (hidden)' : show(r.a)} | ${r.secret && r.kind === 'changed' ? 'different (hidden)' : show(r.b)} |`);
    }
    out.push('');
  }
  return out.join('\n');
}
