import { beeLabel, lineFor } from '../shared/types';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Bee, Cell, CellStatus, HiveApi, HiveState, Run } from '../shared/types';

declare global {
  interface Window {
    hive: HiveApi;
  }
}

export const hive = (): HiveApi => window.hive;

export interface Toast {
  id: number;
  text: string;
  err: boolean;
  /** A button in the message, e.g. Undo (the message then stays 10 seconds). */
  action?: { label: string; run: () => void };
}

export interface Ctx {
  state: HiveState;
  refresh: () => Promise<void>;
  /** Run an action, show its error as a toast, and refresh. Resolves to false when it failed. */
  act: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
  toast: (text: string, err?: boolean, action?: Toast['action']) => void;
  go: (page: Page, cellId?: string) => void;
  focusCell: string | null;
}

export type Page = 'hive' | 'inbox' | 'bees' | 'rules' | 'projects' | 'history' | 'settings';

export const HiveCtx = createContext<Ctx | null>(null);
export const useHive = (): Ctx => useContext(HiveCtx)!;

export function useHiveState() {
  const [state, setState] = useState<HiveState | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);

  const refresh = useCallback(async () => {
    const s = await hive().getState();
    // A task being deleted (its Undo time is still running) is gone everywhere already.
    setState({ ...s, cells: s.cells.filter((c) => !c.deleteAt) });
  }, []);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback((text: string, err = false, action?: Toast['action']) => {
    const id = next.current++;
    setToasts((t) => [...t.slice(-3), { id, text, err, action }]);
    if (action) return void setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 10_000);
    // Long messages and errors stay longer: about one second for every 15 words, at least 4 s (9 s for errors), at most 30 s.
    const words = text.split(/\s+/).length;
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), Math.min(30_000, Math.max(err ? 9000 : 4000, words * 1000 / 2.5)));
  }, []);

  const act = useCallback(
    async (fn: () => Promise<unknown>, ok?: string) => {
      try {
        await fn();
        if (ok) toast(ok);
        return true;
      } catch (e) {
        toast((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
        return false;
      } finally {
        await refresh();
      }
    },
    [refresh, toast]
  );

  useEffect(() => {
    void refresh();
    const off = hive().onChange(() => void refresh());
    // Also refresh every few seconds so times and activity stay current.
    const t = setInterval(() => void refresh(), 5000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [refresh]);

  return { state, toasts, refresh, act, toast, dismiss };
}

// ---------------- how cells look ----------------

export const STATUS: Record<CellStatus, { color: string; label: string }> = {
  queued: { color: 'var(--wait)', label: 'Waiting' },
  running: { color: 'var(--honey)', label: 'Working' },
  approval: { color: 'var(--need)', label: 'Needs your OK' },
  question: { color: 'var(--need)', label: 'Has a question' },
  escalated: { color: 'var(--need)', label: 'Stuck' },
  honey: { color: 'var(--done)', label: 'Honey ready' },
  merged: { color: 'var(--st-merged)', label: 'Done' },
  handed: { color: 'var(--st-handed)', label: 'Taken over' },
  cancelled: { color: 'var(--st-cancelled)', label: 'Removed' }
};

export const NEEDS_YOU: CellStatus[] = ['approval', 'question', 'escalated'];
/** Waiting for you now (a postponed task waits for its time, not for you). */
export const needsYou = (c: Cell) => NEEDS_YOU.includes(c.status) && !c.later;

/** "until tomorrow 09:00", "until you bring it back". */
export function laterLabel(c: Cell): string {
  if (!c.later) return '';
  if (!c.later.until) return 'until you bring it back';
  const d = new Date(c.later.until);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86_400_000);
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `until ${t} today`;
  if (d.toDateString() === tomorrow.toDateString()) return `until tomorrow ${t}`;
  return `until ${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${t}`;
}

/** Removed from the hive (in History under Removed; Restore puts it back). */
export const isRemoved = (c: Cell) => c.status === 'cancelled';

export const ACTIVE: CellStatus[] = ['queued', 'running', 'approval', 'question', 'escalated', 'honey'];

export function cellLabel(c: Cell): string {
  return c.workItemId ? `#${c.workItemId}` : '';
}

/** The bee a cell is at (or will start with). */
/** Planned ahead: its reading bees are done, and it waits for the project folder before coding. */
export const plannedAhead = (c: Cell) => c.status === 'queued' && !!c.note?.startsWith('Plan ready');

export function currentBee(c: Cell, bees: Bee[]): Bee | undefined {
  const pipe = lineFor(c, bees);
  return pipe[Math.min(c.stageIndex, pipe.length - 1)];
}

export function headline(c: Cell, bees: Bee[]): string {
  const bee = currentBee(c, bees);
  switch (c.status) {
    case 'running':
      return c.activity ?? `The ${bee ? beeLabel(bee) : 'bee'} is on it.`;
    case 'queued':
      if (c.note) return c.note;
      if (c.interrupted) return `${c.interrupted === 'slept' ? 'Interrupted when the PC slept' : 'Interrupted when AutoHive closed'}: carrying on where it stopped.`;
      return c.startedAt ? `Waiting to continue with the ${bee ? beeLabel(bee) : 'next bee'}.` : 'Waiting in line. A bee picks this up when one is free.';
    case 'approval':
      return c.approvalKind === 'push' ? 'All bees are done. Approve to push the branch and open the pull request.' : (c.note ?? 'Waiting for your OK.');
    case 'question':
      return `A bee has a question: ${c.question ?? ''}`;
    case 'escalated':
      return c.stop?.why ?? c.note ?? 'A bee is stuck and needs you.';
    case 'honey':
      return c.note ?? 'Honey is ready.';
    default:
      return c.note ?? STATUS[c.status].label;
  }
}

export interface Step {
  name: string;
  beeId?: string;
  state: 'done' | 'now' | 'todo' | 'stuck';
  text: string;
  time: string;
  /** How long the bee worked on this step, and how long it waited for you. */
  took?: string;
  waited?: string;
}

/** "45 s", "4 min", "1 h 20 min". */
export function duration(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** Time the bees worked on a task (its runs), and time it waited for you. */
export function taskTimes(c: Cell, runs: Run[]): { worked: number; waited: number } {
  const worked = runs.filter((r) => r.cellId === c.id && r.endedAt && !r.ask).reduce((n, r) => n + Math.max(0, Date.parse(r.endedAt!) - Date.parse(r.startedAt)), 0);
  const waited = Object.values(c.waitMs ?? {}).reduce((n, x) => n + x, 0) + (c.waitingSince ? Math.max(0, Date.now() - Date.parse(c.waitingSince)) : 0);
  return { worked, waited };
}

export const hhmm = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

/** The cell's story: one line per bee, from its runs, then the pull request. */
export function timeline(c: Cell, bees: Bee[], runs: Run[]): Step[] {
  const pipe = lineFor(c, bees);
  const mine = runs.filter((r) => r.cellId === c.id && !r.dropped && !r.ask);
  const finished = ['honey', 'merged'].includes(c.status);
  const steps: Step[] = pipe.map((b, i) => {
    const last = [...mine].reverse().find((r) => r.beeId === b.id && !r.chat && (r.stage === undefined || r.stage === i));
    const before = finished || i < c.stageIndex || (c.status === 'approval' && c.approvalKind === 'push') || (['handed', 'cancelled'].includes(c.status) && !!last);
    const here = i === c.stageIndex && !finished;
    let state: Step['state'] = before ? 'done' : 'todo';
    let text = before ? last?.summary ?? 'Done' : 'Not started';
    if (here && c.status === 'running') {
      state = 'now';
      text = c.activity?.replace(/^\w+ bee(?: \([^)]*\))?: /, '') ?? 'Working';
    } else if (here && ['approval', 'question', 'escalated'].includes(c.status) && c.approvalKind !== 'push') {
      state = c.status === 'approval' ? 'done' : 'stuck';
      text = last?.summary ?? headline(c, bees);
    } else if (here && plannedAhead(c)) text = 'Waits for the project folder';
    else if (here && c.status === 'queued' && last) text = `Will run again: ${last.summary ?? ''}`;
    const worked = mine.filter((r) => r.beeId === b.id && r.endedAt && (r.stage === undefined || r.stage === i)).reduce((n, r) => n + Math.max(0, Date.parse(r.endedAt!) - Date.parse(r.startedAt)), 0);
    const waited = (c.waitMs?.[b.id] ?? 0) + (here && c.waitingSince ? Math.max(0, Date.now() - Date.parse(c.waitingSince)) : 0);
    return {
      name: b.step ? `${b.name} bee · ${b.step}` : `${b.name} bee`,
      beeId: b.id,
      state,
      text,
      time: last ? hhmm(last.endedAt ?? last.startedAt) : '',
      took: worked ? duration(worked) : undefined,
      waited: waited >= 30_000 ? duration(waited) : undefined
    };
  });
  const answerOnly = !pipe.some((b) => b.tools.includes('edit'));
  steps.push({
    name: answerOnly ? 'Honey (the answer)' : c.workMode === 'direct' ? 'Honey (changes for you)' : 'Honey (pull request)',
    state: finished ? 'done' : c.approvalKind === 'push' && c.status === 'approval' ? 'stuck' : 'todo',
    text: c.prUrl ? 'Pull request opened' : finished ? (c.workMode === 'direct' ? 'Changes ready in your folder' : 'Branch pushed') : 'Not yet',
    time: finished ? hhmm(c.finishedAt) : ''
  });
  return steps;
}

export const money = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

/** "bees 18 min, waited 41 min" for a task's header (empty before any bee ran). */
export function timesLabel(c: Cell, runs: Run[]): string {
  const t = taskTimes(c, runs);
  if (!t.worked) return '';
  return `bees ${duration(t.worked)}${t.waited >= 60_000 ? `, waited ${duration(t.waited)} for you` : ''}`;
}

export interface WeekUsage {
  tasks: number;
  cost: number;
  avgWorked: number;
  avgWaited: number;
  byDay: { day: string; tasks: number; cost: number }[];
  byProject: { name: string; tasks: number; cost: number }[];
  byMode: { mode: string; tasks: number; avgWorked: number; avgCost: number }[];
}

/** This week (since Monday): tasks the bees worked on, Claude usage, and average times. */
export function weekUsage(cells: Cell[], runs: Run[], projects: { id: string; name: string }[], now = new Date()): WeekUsage {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const since = monday.getTime();
  const weekRuns = runs.filter((r) => Date.parse(r.startedAt) >= since);
  const ids = new Set(weekRuns.map((r) => r.cellId));
  const mine = cells.filter((c) => ids.has(c.id));
  const cost = weekRuns.reduce((n, r) => n + (r.costUsd || 0), 0);
  const times = mine.map((c) => taskTimes(c, runs));
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const days = new Map<string, { tasks: Set<string>; cost: number }>();
  for (const r of weekRuns) {
    const d = new Date(r.startedAt).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    const e = days.get(d) ?? { tasks: new Set<string>(), cost: 0 };
    e.tasks.add(r.cellId);
    e.cost += r.costUsd || 0;
    days.set(d, e);
  }
  const byProject = projects
    .map((p) => {
      const cs = mine.filter((c) => c.projectId === p.id);
      return { name: p.name, tasks: cs.length, cost: weekRuns.filter((r) => cs.some((c) => c.id === r.cellId)).reduce((n, r) => n + (r.costUsd || 0), 0) };
    })
    .filter((x) => x.tasks);
  const byMode = (['lead', 'separate'] as const)
    .map((m) => {
      const cs = mine.filter((c) => (c.beeMode ?? 'separate') === m);
      return {
        mode: m === 'lead' ? 'Lead bee' : 'Separate bees',
        tasks: cs.length,
        avgWorked: avg(cs.map((c) => taskTimes(c, runs).worked)),
        avgCost: avg(cs.map((c) => runs.filter((r) => r.cellId === c.id).reduce((n, r) => n + (r.costUsd || 0), 0)))
      };
    })
    .filter((x) => x.tasks);
  return {
    tasks: mine.length,
    cost,
    avgWorked: avg(times.map((t) => t.worked)),
    avgWaited: avg(times.map((t) => t.waited)),
    byDay: [...days].map(([day, e]) => ({ day, tasks: e.tasks.size, cost: e.cost })),
    byProject,
    byMode
  };
}

/** The bees a task works with, as a key: "all" (with how the bees worked), or the chosen bees. */
export function lineKey(c: Pick<Cell, 'beeIds' | 'beeMode'>): string {
  if (!c.beeIds?.length) return `all:${c.beeMode ?? 'separate'}`;
  const ids = c.beeIds.map((id) => (id.startsWith('lead-') ? { understand: 'triage', investigate: 'investigator', plan: 'planner', code: 'coder', test: 'tester' }[id.slice(5)] ?? id : id));
  return [...new Set(ids)].join('+');
}

/**
 * A rough guide from your own past tasks with the same bees: "usually 6–9 min, about $0.80".
 * This project's tasks first, all projects when it has fewer than 3. Null below 3 similar tasks.
 */
export function estimate(cells: Cell[], runs: Run[], projectId: string, key: string): { low: number; high: number; cost: number; n: number; where: 'project' | 'all' } | null {
  const done = (c: Cell) => ['honey', 'merged', 'handed'].includes(c.status) && lineKey(c) === key;
  const pick = (cs: Cell[]) => cs.map((c) => ({ t: taskTimes(c, runs).worked, cost: c.costUsd })).filter((x) => x.t > 0);
  let where: 'project' | 'all' = 'project';
  let xs = pick(cells.filter((c) => c.projectId === projectId && done(c)));
  if (xs.length < 3) {
    xs = pick(cells.filter(done));
    where = 'all';
  }
  if (xs.length < 3) return null;
  const ts = xs.map((x) => x.t).sort((a, b) => a - b);
  const q = (p: number) => ts[Math.min(ts.length - 1, Math.max(0, Math.round(p * (ts.length - 1))))];
  const costs = xs.map((x) => x.cost).sort((a, b) => a - b);
  return { low: q(0.25), high: q(0.75), cost: costs[Math.floor(costs.length / 2)], n: xs.length, where };
}

/** "usually 6–9 min, about $0.80". */
export function estimateText(e: NonNullable<ReturnType<typeof estimate>>): string {
  const a = duration(e.low);
  const b = duration(e.high);
  return `usually ${a === b ? a : `${a.replace(/ min$/, '')}–${b}`}, about ${money(e.cost)}`;
}
