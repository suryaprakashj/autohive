import fs from 'node:fs';
import path from 'node:path';
import type { AccessRequest, Cell, Config, Project } from '../shared/types';

/**
 * Other projects a bee may read (never change), and finding a project's folder when a bee asks for
 * one by name ("TaskTrack.Api").
 */

export interface OtherProject {
  name: string;
  path: string;
  how?: string;
  kind: 'connected' | 'allowed' | 'project';
}

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * What a bee working on this task may read besides its own folder: the project's connected projects,
 * folders you allowed for this task, and (unless you asked to be asked) your other AutoHive projects.
 */
export function otherProjects(cell: Cell, project: Project, projects: Project[], cfg: Pick<Config, 'askBeforeOtherProject'>): OtherProject[] {
  const out: OtherProject[] = [];
  const add = (o: OtherProject) => {
    if (!o.path || same(o.path, project.repoPath) || out.some((x) => same(x.path, o.path))) return;
    if (!fs.existsSync(o.path)) return;
    out.push(o);
  };
  for (const c of project.connected ?? []) {
    const p = c.projectId ? projects.find((x) => x.id === c.projectId) : undefined;
    add({ name: p?.name ?? c.name, path: p?.repoPath ?? c.path, how: c.how, kind: 'connected' });
  }
  for (const a of cell.access ?? []) add({ name: a.name, path: a.path, kind: 'allowed' });
  if (!cfg.askBeforeOtherProject) for (const p of projects) if (p.id !== project.id && p.enabled !== false) add({ name: p.name, path: p.repoPath, kind: 'project' });
  return out;
}

/** Every folder mapped in Visual Studio's TFVC workspaces on this PC. */
export function workspaceFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  const root = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Microsoft', 'Team Foundation') : '';
  const out = new Set<string>();
  if (!root || !fs.existsSync(root)) return [];
  for (const ver of safeList(root)) {
    let xml = '';
    try {
      xml = fs.readFileSync(path.join(root, ver, 'Cache', 'VersionControl.config'), 'utf8');
    } catch {
      continue;
    }
    for (const m of xml.matchAll(/<MappedPath\b[^>]*\bpath="([^"]*)"/gi)) {
      const p = m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
      if (p) out.add(p);
    }
  }
  return [...out];
}

function safeList(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** "TaskTrack.Api" → ["tasktrack", "api"]; long words weigh most. */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !['dev', 'feature', 'office', 'the', 'and', 'contoso', 'pal'].includes(w));
}

/** How well a folder or project name matches what the bee asked for (0: not at all). */
export function matchScore(wanted: string, candidate: string): number {
  const want = nameWords(wanted);
  if (!want.length) return 0;
  const have = candidate.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const glued = candidate.toLowerCase().replace(/[^a-z0-9]+/g, '');
  let score = 0;
  for (const w of want) if (have.includes(w) || glued.includes(w)) score += w.length;
  // The name in full (TaskTrack.Api → tasktrackapi) counts extra.
  if (glued.includes(want.join(''))) score += 10;
  return score;
}

/**
 * Folders that may be the project a bee asked for, best first: your AutoHive projects, folders in
 * your TFVC workspaces, and folders next to your projects (where Git repositories usually sit).
 */
export function findProjectFolders(name: string, projects: Project[], env: NodeJS.ProcessEnv = process.env, maxDepth = 3): AccessRequest['candidates'] {
  const found: (AccessRequest['candidates'][number] & { score: number })[] = [];
  const push = (c: AccessRequest['candidates'][number], score: number) => {
    if (score <= 0 || found.some((f) => same(f.path, c.path))) return;
    found.push({ ...c, score });
  };
  for (const p of projects) {
    const m = matchScore(name, p.name + ' ' + p.repoPath);
    if (m > 0) push({ name: p.name, path: p.repoPath, projectId: p.id, from: 'Your AutoHive projects' }, m + 5);
  }

  const walk = (dir: string, depth: number, from: string) => {
    if (depth > maxDepth || found.length > 60) return;
    for (const e of safeList(dir)) {
      if (/^(\$tf|\.tf|\.git|\.vs|bin|obj|node_modules|packages|dist)$/i.test(e)) continue;
      const full = path.join(dir, e);
      let isDir = false;
      try {
        isDir = fs.statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (!isDir) continue;
      const s = matchScore(name, e);
      if (s > 0) push({ name: e, path: full, from }, s);
      walk(full, depth + 1, from);
    }
  };
  for (const w of workspaceFolders(env)) {
    if (!fs.existsSync(w)) continue;
    const s = matchScore(name, w);
    if (s > 0) push({ name: path.basename(w), path: w, from: 'Your TFVC workspaces' }, s);
    walk(w, 1, 'Your TFVC workspaces');
  }
  const parents = new Set(projects.map((p) => path.dirname(p.repoPath)).filter((d) => d && fs.existsSync(d)));
  for (const d of parents) walk(d, 1, 'Next to your projects');

  // A match inside one of your AutoHive projects: that project comes first (it already holds the code).
  const inside = (child: string, parent: string) => path.resolve(child).toLowerCase().startsWith(path.resolve(parent).toLowerCase() + path.sep);
  for (const f of found) {
    if (!f.projectId) continue;
    const best = Math.max(0, ...found.filter((x) => !x.projectId && inside(x.path, f.path)).map((x) => x.score));
    if (best) f.score = Math.max(f.score, best + 5);
  }
  return found
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
    .slice(0, 8)
    .map(({ score: _s, ...c }) => c);
}

/** Group the files a bee read in other projects: "TaskTrack: NotificationController.cs, ...". */
export function readsInOthers(tools: { name: string; input: Record<string, unknown> }[] | undefined, others: OtherProject[]): { name: string; files: string[] }[] {
  const out = new Map<string, Set<string>>();
  for (const t of tools ?? []) {
    if (!['Read', 'Grep', 'Glob'].includes(t.name)) continue;
    const f = String(t.input.file_path ?? t.input.path ?? '');
    if (!f) continue;
    const full = path.resolve(f).toLowerCase();
    const o = others.find((x) => full === path.resolve(x.path).toLowerCase() || full.startsWith(path.resolve(x.path).toLowerCase() + path.sep));
    if (!o) continue;
    const set = out.get(o.name) ?? new Set<string>();
    if (t.name === 'Read') set.add(path.basename(f));
    out.set(o.name, set);
  }
  return [...out].map(([name, files]) => ({ name, files: [...files] }));
}
