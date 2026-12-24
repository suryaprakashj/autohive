import fs from 'node:fs';
import path from 'node:path';
import type { Bee, Config, ImportChoices, Project, Rule, SetupPreview, TaskTemplate } from '../shared/types';
import { BUILT_IN_RULES } from '../shared/types';

/**
 * A backup of your setup: bees, rules (yours and your changes to built-in ones), templates, your
 * words and your settings. Never in it: the PAT or any password, project folders, the Azure
 * DevOps address, tasks, history or logs. Rules for a project name it by name, not by its id.
 */
export interface SetupFile {
  kind: 'autohive-setup';
  version: string;
  madeAt: string;
  bees: Bee[];
  rules: (Rule & { projectNames?: string[]; offForNames?: string[] })[];
  builtIn: Record<string, { text?: string; deleted?: boolean; offForNames?: string[] }>;
  templates: TaskTemplate[];
  words: string[];
  settings: Partial<Config>;
}

/** The settings a backup carries (no secrets, no paths, nothing about this PC). */
const SETTINGS: (keyof Config)[] = ['mode', 'gates', 'maxPerDay', 'maxParallel', 'maxCostPerDayUsd', 'maxCostPerTaskUsd', 'hours', 'pollMinutes', 'notify', 'askBeforeOtherProject', 'beeMode', 'morningSummary'];
export const SETTING_LABELS: Record<string, string> = {
  mode: 'Auto Mode', gates: 'Approvals', maxPerDay: 'Cells per day', maxParallel: 'Bees at once', maxCostPerDayUsd: 'Usage limit per day', maxCostPerTaskUsd: 'Usage limit per task',
  hours: 'Working hours', pollMinutes: 'How often to look at Boards', notify: 'Notifications', askBeforeOtherProject: 'Ask before reading another project', beeMode: 'How the bees work', morningSummary: 'Morning summary', typing: 'Typing switches'
};

export function makeSetup(cfg: Config, bees: Bee[], projects: Project[], version: string): SetupFile {
  const name = (id: string) => projects.find((p) => p.id === id)?.name;
  const names = (ids?: string[]) => (ids ?? []).map(name).filter(Boolean) as string[];
  const settings: Partial<Config> = {};
  for (const k of SETTINGS) (settings as Record<string, unknown>)[k] = cfg[k];
  settings.typing = { underline: cfg.typing.underline, autocorrect: cfg.typing.autocorrect, words: [] };
  return {
    kind: 'autohive-setup',
    version,
    madeAt: new Date().toISOString(),
    bees,
    rules: (cfg.rules ?? []).map((r) => ({ ...r, projectIds: [], offFor: [], projectNames: [...names(r.projectIds), ...(r.pendingProjects ?? [])], offForNames: names(r.offFor) })),
    builtIn: Object.fromEntries(Object.entries(cfg.builtInRules ?? {}).map(([id, e]) => [id, { text: e.text, deleted: e.deleted, offForNames: names(e.offFor) }])),
    templates: cfg.templates ?? [],
    words: cfg.typing?.words ?? [],
    settings
  };
}

export function readSetup(file: string): SetupFile {
  let j: SetupFile;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('This file is not an AutoHive backup (it could not be read).');
  }
  if (j?.kind !== 'autohive-setup') throw new Error('This file is not an AutoHive backup.');
  return { ...j, bees: j.bees ?? [], rules: j.rules ?? [], builtIn: j.builtIn ?? {}, templates: j.templates ?? [], words: j.words ?? [], settings: j.settings ?? {} };
}

export function previewSetup(file: string, j: SetupFile, cfg: Config, bees: Bee[], projects: Project[]): SetupPreview {
  const have = new Set(projects.map((p) => p.name.toLowerCase()));
  return {
    file,
    madeAt: j.madeAt,
    version: j.version,
    bees: j.bees.map((b) => ({ id: b.id, name: b.name, exists: bees.some((x) => x.id === b.id) })),
    rules: j.rules.map((r) => ({
      id: r.id,
      text: r.text,
      exists: (cfg.rules ?? []).some((x) => x.id === r.id),
      projects: r.projectNames ?? [],
      missingProjects: (r.projectNames ?? []).filter((n) => !have.has(n.toLowerCase()))
    })),
    builtIn: Object.entries(j.builtIn)
      .filter(([id]) => BUILT_IN_RULES.some((r) => r.id === id))
      .map(([id, e]) => ({ id, text: e.text?.trim() || BUILT_IN_RULES.find((r) => r.id === id)!.text, change: e.deleted ? ('deleted' as const) : e.text?.trim() ? ('edited' as const) : ('off' as const) })),
    templates: j.templates.map((t) => ({ id: t.id, name: t.name, exists: (cfg.templates ?? []).some((x) => x.id === t.id) })),
    words: j.words.length,
    settings: Object.keys(j.settings).map((k) => SETTING_LABELS[k] ?? k)
  };
}

const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Bring a backup in. replace: yours with the same id are replaced, new ones added. add: everything
 * comes in alongside yours (a bee or rule with the same id gets a new id, "(imported)"). skip.
 * Returns the new config and bees to save, and a line saying what changed.
 */
export function applySetup(j: SetupFile, choices: ImportChoices, cfg: Config, bees: Bee[], projects: Project[]): { cfg: Config; bees: Bee[]; said: string } {
  const byName = (n: string) => projects.find((p) => p.name.toLowerCase() === n.toLowerCase())?.id;
  const next: Config = { ...cfg, rules: [...(cfg.rules ?? [])], templates: [...(cfg.templates ?? [])], builtInRules: { ...(cfg.builtInRules ?? {}) }, typing: { ...cfg.typing, words: [...(cfg.typing?.words ?? [])] } };
  let outBees = [...bees];
  const said: string[] = [];

  if (choices.bees !== 'skip' && j.bees.length) {
    for (const b of j.bees) {
      const i = outBees.findIndex((x) => x.id === b.id);
      if (choices.bees === 'replace' || i < 0) {
        if (i >= 0) outBees[i] = b;
        else outBees.push(b);
      } else outBees.push({ ...b, id: uid('bee'), name: `${b.name} (imported)`, order: Math.max(0, ...outBees.map((x) => x.order)) + 1 });
    }
    said.push(`${j.bees.length} bee${j.bees.length === 1 ? '' : 's'}`);
  }

  if (choices.rules !== 'skip' && (j.rules.length || Object.keys(j.builtIn).length)) {
    for (const r of j.rules) {
      const names = r.projectNames ?? [];
      const ids = names.map(byName).filter(Boolean) as string[];
      const pending = names.filter((n) => !byName(n));
      const { projectNames: _a, offForNames, ...rest } = r;
      const rule: Rule = { ...rest, projectIds: ids, offFor: (offForNames ?? []).map(byName).filter(Boolean) as string[], pendingProjects: pending.length ? pending : undefined, builtIn: undefined };
      const i = next.rules.findIndex((x) => x.id === r.id);
      if (choices.rules === 'replace' || i < 0) {
        if (i >= 0) next.rules[i] = rule;
        else next.rules.push(rule);
      } else next.rules.push({ ...rule, id: uid('r') });
    }
    // Your changes to the built-in rules. What AutoHive enforces in its own code is never changed by a file.
    for (const [id, e] of Object.entries(j.builtIn)) {
      if (!BUILT_IN_RULES.some((r) => r.id === id)) continue;
      if (choices.rules === 'add' && next.builtInRules[id]) continue;
      next.builtInRules[id] = { text: e.text, deleted: e.deleted, offFor: (e.offForNames ?? []).map(byName).filter(Boolean) as string[] };
    }
    said.push(`${j.rules.length} rule${j.rules.length === 1 ? '' : 's'}`);
  }

  if (choices.templates !== 'skip' && j.templates.length) {
    for (const t of j.templates) {
      const i = next.templates.findIndex((x) => x.id === t.id);
      if (choices.templates === 'replace' || i < 0) {
        if (i >= 0) next.templates[i] = t;
        else next.templates.push(t);
      } else next.templates.push({ ...t, id: uid('t'), name: `${t.name} (imported)` });
    }
    said.push(`${j.templates.length} template${j.templates.length === 1 ? '' : 's'}`);
  }

  // Your words always join (they only help the spell checker).
  const words = new Set(next.typing.words.map((w) => w.toLowerCase()));
  for (const w of j.words) if (!words.has(w.toLowerCase())) next.typing.words.push(w);

  if (choices.settings === 'replace') {
    for (const k of SETTINGS) if (k in j.settings) (next as unknown as Record<string, unknown>)[k] = (j.settings as Record<string, unknown>)[k];
    if (j.settings.typing) next.typing = { ...next.typing, underline: !!j.settings.typing.underline, autocorrect: !!j.settings.typing.autocorrect };
    // An imported file never wakes the hive or starts work by itself.
    next.paused = cfg.paused;
    said.push('settings');
  }
  return { cfg: next, bees: outBees, said: said.length ? `Imported ${said.join(', ')}.` : 'Nothing was imported.' };
}

/** A rule waiting for a project by name gets it when that project is added. */
export function linkPendingRules(cfg: Config, project: Project): Config | null {
  let changed = false;
  const rules = (cfg.rules ?? []).map((r) => {
    if (!r.pendingProjects?.some((n) => n.toLowerCase() === project.name.toLowerCase())) return r;
    changed = true;
    const left = r.pendingProjects.filter((n) => n.toLowerCase() !== project.name.toLowerCase());
    return { ...r, projectIds: [...new Set([...r.projectIds, project.id])], pendingProjects: left.length ? left : undefined };
  });
  return changed ? { ...cfg, rules } : null;
}

/** A backup before an upgrade changes your data (the last 3 are kept). */
export function upgradeBackup(dir: string, j: SetupFile, fromVersion: string): string {
  const folder = path.join(dir, 'setup-backups');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `before-${fromVersion}-to-${j.version}-${new Date().toISOString().slice(0, 10)}.autohive`);
  fs.writeFileSync(file, JSON.stringify(j, null, 2));
  const all = fs
    .readdirSync(folder)
    .filter((f) => f.endsWith('.autohive'))
    .map((f) => ({ f, t: fs.statSync(path.join(folder, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const x of all.slice(3)) fs.rmSync(path.join(folder, x.f), { force: true });
  return file;
}
