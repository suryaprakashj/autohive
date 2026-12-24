import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AskEntry, Bee, Cell, CellStatus, Config, Decision, Depth, NewCellOptions, Project, Run, StopAction, ThreadMessage } from '../shared/types';
import { copySession, pruneCopies, restoreSession } from './sessions';
import { buildPrompt, followUpPrompt, parseAccess, parseResult, ParsedResult, toolRules } from './bees';
import { findProjectFolders, otherProjects, readsInOthers } from './others';
import type { Store } from './db';
import type { BeeRunner } from './runner';
import { BASE_PRICES, modelFamily } from './runner';
import type { WorkItem } from './azure';
import { settle, touchedFiles, touchedFromLogs } from './ownership';
import { beeHookSettings, tfAdd } from './tfvc';
import { beeLabel, lineFor, rulesFor as rulesForProject } from '../shared/types';
import { ChangeTracker } from './changes';
import { localDate, newId, nowIso, slugify } from './util';

export interface GitLike {
  currentBranch?(repo: string): Promise<string>;
  createWorktree(repo: string, worktree: string, branch: string, base: string): Promise<void>;
  removeWorktree(repo: string, worktree: string): Promise<void>;
  commitAll(worktree: string, message: string): Promise<boolean>;
  changedFiles(worktree: string, base: string): Promise<string[]>;
  push(worktree: string, branch: string): Promise<void>;
  /** Delete one of AutoHive's own branches (Delete for good, when you ask). */
  deleteBranch?(repo: string, branch: string): Promise<void>;
}

export interface AzureLike {
  taggedWorkItems(project: string, tag: string, types: string[]): Promise<WorkItem[]>;
  myWorkItems(project: string, types: string[], top?: number): Promise<WorkItem[]>;
  queryWorkItems(project: string, queryId: string): Promise<WorkItem[]>;
  comment(project: string, workItemId: number, text: string): Promise<void>;
  findPullRequest(project: string, repoId: string, branch: string): Promise<{ id: number; url: string } | null>;
  createPullRequest(
    project: string,
    repoId: string,
    o: { branch: string; target: string; title: string; description: string; workItemId: number | null; draft: boolean }
  ): Promise<{ id: number; url: string }>;
}

export interface QueenDeps {
  store: () => Store;
  dataDir: () => string;
  runner: BeeRunner;
  git: GitLike;
  /** The Azure DevOps client for a project's collection, or null when not connected. */
  azure: (project: Project) => AzureLike | null;
  claudePath: () => string;
  /** Bring a project up to date with the server (Get Latest / pull / fetch). */
  sync?: (project: Project) => Promise<{ ok: boolean; message: string }>;
  /** Visual Studio's tf.exe, if found. */
  tf?: () => string | null;
  /** Earlier tasks that touched the same code, as one line each for the bees. */
  related?: (cell: Cell) => Promise<string[]>;
  /** Quick checks before a task starts; a problem stops it with a clear message. */
  preflight?: (project: Project) => string | null;
  /** False when Git is missing: new tasks wait (AutoHive needs Git to record the folder). */
  gitOk?: () => boolean;
  /** Where to look for another project's folder (defaults to this PC's environment). */
  env?: NodeJS.ProcessEnv;
  /** Where Claude Code keeps its conversations (defaults to this PC's environment). */
  claudeEnv?: NodeJS.ProcessEnv;
  onChange: () => void;
  now?: () => Date;
}

/**
 * Files named in the bees' answers so far (the plan) that exist in the project folder and are
 * read-only. Paths are matched loosely: anything that looks like a file path with an extension.
 */
export function readOnlyInPlan(cellDir: string, repo: string): string[] {
  let text = '';
  try {
    for (const f of fs.readdirSync(cellDir)) if (/^\d\d-.*\.md$/.test(f)) text += '\n' + fs.readFileSync(path.join(cellDir, f), 'utf8');
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const m of text.matchAll(/[\w$.\-\\/]+\.(cs|sql|ts|html|scss|css|json|config|cshtml|vb|js|xml|resx|csproj)\b/gi)) {
    const rel = m[0].replace(/^[\\/]+/, '').replace(/[\\/]/g, path.sep);
    const full = path.resolve(repo, rel);
    if (!full.startsWith(path.resolve(repo)) || out.size > 40) continue;
    try {
      const st = fs.statSync(full);
      // Windows read-only attribute: Node shows it as no write bit.
      if (st.isFile() && (st.mode & 0o200) === 0) out.add(path.relative(repo, full));
    } catch {
      /* not a file in the project */
    }
  }
  return [...out];
}

/** The first sentence of a long explanation, for the one-line reason on a stop. */
export function shortReason(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const first = /^(.{12,}?[.!?])(\s|$)/.exec(t)?.[1] ?? t;
  return first.length > 120 ? first.slice(0, 117).replace(/\s+\S*$/, '') + '…' : first;
}

/** True when the hive may start work at this time of day. */
export function withinHours(hours: Config['hours'], d: Date): boolean {
  const h = d.getHours();
  if (hours === 'night') return h >= 21 || h < 7;
  if (hours === 'office') return d.getDay() >= 1 && d.getDay() <= 5 && h >= 9 && h < 18;
  return true;
}

/**
 * The Queen runs the loop. She is plain code, not AI: she picks up work items, hands each
 * cell to the bees in order, stops where the beekeeper must decide, retries within limits,
 * and opens the pull request. Bees do the thinking; the Queen keeps the hive safe and predictable.
 */
export class Queen {
  private active = new Map<string, AbortController>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private lastPoll = 0;
  private lastPollError = '';

  constructor(private d: QueenDeps) {}

  private get store(): Store {
    return this.d.store();
  }
  private now(): Date {
    return this.d.now ? this.d.now() : new Date();
  }
  private changed(): void {
    this.d.onChange();
  }
  private event(cell: Cell | null, text: string): void {
    this.store.addEvent(cell?.id ?? null, cell ? `${cell.workItemId ? '#' + cell.workItemId : cell.title}: ${text}` : text);
  }
  private save(cell: Cell): void {
    // Time spent waiting for you, per step: from when the task started waiting until it moves on.
    const waiting = ['approval', 'question', 'escalated'].includes(cell.status);
    if (waiting && !cell.waitingSince) {
      cell.waitingSince = nowIso();
      cell.waitingStep = this.pipelineFor(cell)[cell.stageIndex]?.id ?? 'end';
    }
    if (!waiting && cell.waitingSince) {
      const key = cell.waitingStep ?? 'end';
      cell.waitingStep = undefined;
      const ms = Math.max(0, Date.now() - Date.parse(cell.waitingSince));
      cell.waitMs = { ...(cell.waitMs ?? {}), [key]: (cell.waitMs?.[key] ?? 0) + ms };
      cell.waitingSince = undefined;
    }
    if (cell.withBees && !['running', 'queued'].includes(cell.status)) cell.withBees = undefined;
    cell.updatedAt = nowIso();
    this.store.saveCell(cell);
    this.changed();
  }

  private held = new Set<string>();
  /** Keep a task from starting while Get latest works on its folder. */
  hold(id: string, on: boolean): void {
    if (on) this.held.add(id);
    else this.held.delete(id);
  }
  isActive(id: string): boolean {
    return this.active.has(id);
  }

  isHeld(id: string): boolean {
    return this.held.has(id);
  }

  /**
   * Direct mode: sort out who changed what since AutoHive last looked at the folder. touched: the
   * files a bee just wrote (null: every change is the bees'). Everything else is yours or your
   * team's and moves into the task's starting point, so it never shows as the bees' work.
   */
  async settleFolder(cell: Cell, project: Project, touched: Set<string> | null, label: string): Promise<void> {
    if (this.modeOf(cell, project) !== 'direct' || !cell.baseRef || cell.syncing) return;
    const t = await this.tracker(cell, project);
    if (!cell.beeFiles) {
      // Started before AutoHive kept track: read what the bees wrote from their run logs.
      touched = touchedFromLogs(this.store.runs(cell.id).map((r) => r.logFile), project.repoPath);
      label = 'sorting out an older task';
    }
    const o = await settle(t, { base: cell.baseRef, last: cell.lastRef, beeFiles: cell.beeFiles }, touched, label);
    const fresh = this.store.cell(cell.id) ?? cell;
    for (const c of fresh === cell ? [cell] : [cell, fresh]) {
      c.baseRef = o.base;
      c.lastRef = o.last;
      c.beeFiles = o.beeFiles;
    }
    this.save(fresh);
    if (o.moved) this.event(fresh, `${o.moved} change${o.moved === 1 ? '' : 's'} made outside AutoHive (by you, or Get Latest in Visual Studio) kept out of the bees' changes`);
  }

  /** Task that is claiming a direct-mode folder right now (between the check and its snapshot). */
  private claims = new Map<string, string>();

  /** A task whose bees all only read (Plan only, a review): it never needs the project folder to itself. */
  onlyReads(c: Cell): boolean {
    return this.pipelineFor(c).every((b) => this.readsOnly(b));
  }

  /** A bee that only reads: it neither edits files nor runs builds, so it may run while another task owns the folder. */
  readsOnly(bee: Bee): boolean {
    return !bee.tools.includes('edit') && !bee.tools.includes('build');
  }

  /** The task that owns a direct-mode folder: it took its snapshot and is not finished. */
  folderOwner(project: Project, exceptId: string, cells: Cell[] = this.store.cells()): Cell | undefined {
    const claimed = this.claims.get(project.id);
    if (claimed && claimed !== exceptId) {
      const c = cells.find((x) => x.id === claimed);
      if (c) return c;
    }
    const OPEN = ['queued', 'running', 'approval', 'question', 'escalated', 'honey'];
    return cells.find((o) => o.id !== exceptId && o.projectId === project.id && o.baseRef && OPEN.includes(o.status) && this.modeOf(o, project) === 'direct');
  }

  /** A task planning ahead: started, but has not taken the folder yet. */
  private isAhead(c: Cell, project: Project): boolean {
    if (c.baseRef || this.modeOf(c, project) !== 'direct' || this.onlyReads(c) || c.later || c.deleteAt) return false;
    return this.active.has(c.id) || ['running', 'approval', 'question'].includes(c.status) || (c.status === 'queued' && c.stageIndex > 0);
  }

  /**
   * Direct mode: just before the first bee that edits or builds, take the folder. If another task
   * owns it, wait with the plan ready. Then get latest (if set), check the branch, and snapshot.
   * Returns false when the cell must wait or was escalated.
   */
  private async claimFolder(cell: Cell, project: Project): Promise<boolean> {
    const owner = this.folderOwner(project, cell.id);
    if (owner) {
      cell.status = 'queued';
      cell.activity = undefined;
      cell.note = `Plan ready. Coding starts when the project folder is free (in use by ${owner.workItemId ? '#' + owner.workItemId : owner.title}).`;
      this.save(cell);
      this.event(cell, 'planned ahead; coding waits for the project folder');
      return false;
    }
    this.claims.set(project.id, cell.id);
    try {
      if ((cell.syncBefore ?? project.syncBeforeTask) && this.d.sync) {
        cell.activity = 'Syncing with the server';
        this.save(cell);
        const r = await this.d.sync(project).catch((e) => ({ ok: false, message: (e as Error).message }));
        this.store.saveProject({ ...this.store.projects().find((p) => p.id === project.id)!, lastSync: { at: nowIso(), ok: r.ok, message: r.message } });
        this.event(cell, r.ok ? `before coding: ${r.message}` : `could not sync (${r.message}); continuing with the folder as it is`);
      }
      if (project.vcs === 'git' && project.workBranch && this.d.git.currentBranch) {
        // Never switch the developer's branch: ask them to, if the folder is on another one.
        const on = await this.d.git.currentBranch(project.repoPath);
        if (on && on !== project.workBranch) {
          this.escalate(
            cell,
            `Your project folder is on branch "${on}", but ${project.name} works on "${project.workBranch}". Switch to "${project.workBranch}" in your folder (git checkout ${project.workBranch}), or change the working branch in Projects, then click Retry.`
          );
          return false;
        }
      }
      // Record the folder as it is, so the bees' changes can be shown and undone on their own.
      cell.activity = 'Taking a snapshot of the project folder';
      this.save(cell);
      const t = await this.tracker(cell, project);
      cell.worktree = project.repoPath;
      if (project.vcs === 'git' && this.d.git.currentBranch) cell.branch = await this.d.git.currentBranch(project.repoPath);
      cell.baseRef = await t.snapshot(`Before AutoHive task ${cell.workItemId ?? cell.id}`);
      cell.lastRef = cell.baseRef;
      cell.beeFiles = [];
      this.save(cell);
      this.event(cell, `bees now change files directly in ${project.repoPath}; a snapshot was taken first`);
      return true;
    } finally {
      if (this.claims.get(project.id) === cell.id) this.claims.delete(project.id);
    }
  }

  /** Where a cell's bees work: fixed when the cell starts, otherwise the project's setting. */
  modeOf(cell: Cell, project?: Project): 'direct' | 'separate' {
    return cell.workMode ?? project?.workMode ?? 'separate';
  }

  /** Reads and undoes a cell's changes. */
  async tracker(cell: Cell, project: Project): Promise<ChangeTracker> {
    if (this.modeOf(cell, project) === 'direct') {
      return ChangeTracker.forFolder(path.join(this.d.dataDir(), 'snapshots', project.id), project.repoPath);
    }
    return ChangeTracker.forWorktree(cell.worktree);
  }

  /** The commit or snapshot a cell's changes are compared with. */
  async baseOf(cell: Cell, project: Project, t: ChangeTracker): Promise<string> {
    if (cell.baseRef) return cell.baseRef;
    return t.mergeBase(project.defaultBranch);
  }

  /** The normal line of bees (no bug-only or pick-only bees). */
  pipeline(): Bee[] {
    return lineFor({ isBug: false, beeMode: this.store.getConfig().beeMode }, this.store.bees()).filter((b) => (b.when ?? 'all') === 'all');
  }

  /** The bees that work on this task, in order (a simple bug skips the Planner and the Tester: see lineFor). */
  pipelineFor(cell: Pick<Cell, 'beeIds' | 'isBug' | 'level' | 'fixReady' | 'beeMode'>): Bee[] {
    return lineFor(cell, this.store.bees());
  }

  get runningCount(): number {
    return this.active.size;
  }

  // ---------------- loop ----------------

  start(intervalMs = 15_000): void {
    // Cells that were running when AutoHive closed: the bee carries on in the same conversation.
    for (const c of this.store.cells(['running'])) this.interrupt(c, 'closed');
    this.stopTimer();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      this.housekeeping();
      const cfg = this.store.getConfig();
      if (cfg.paused || !withinHours(cfg.hours, this.now())) return;
      if (Date.now() - this.lastPoll >= cfg.pollMinutes * 60_000) await this.pickUp().catch(() => 0);
      // Without Git no task can start (the banner says how to fix it); running ones carry on.
      if (!this.d.gitOk || this.d.gitOk()) this.startQueued(cfg);
    } finally {
      this.ticking = false;
    }
  }

  private startQueued(cfg: Config): void {
    const today = localDate(this.now());
    const cells = this.store.cells();
    let startedToday = cells.filter((c) => c.startedAt && localDate(new Date(c.startedAt)) === today).length;
    const costToday = this.costToday();
    if (cfg.maxCostPerDayUsd !== null && costToday >= cfg.maxCostPerDayUsd) return;
    const projects = new Map(this.store.projects().map((p) => [p.id, p]));
    for (const c of cells.filter((x) => x.status === 'queued' && !x.later && !x.deleteAt)) {
      if (this.active.size >= cfg.maxParallel) break;
      if (this.active.has(c.id)) continue;
      if (this.held.has(c.id) || c.syncing) continue;
      if (c.conflicts?.length) {
        const note = `${c.conflicts.length} conflict${c.conflicts.length === 1 ? '' : 's'} after sync: resolve them in View changes, then the bees continue.`;
        if (c.note !== note) {
          c.note = note;
          this.save(c);
        }
        continue;
      }
      // Bees working directly in a folder take turns: only one task edits the folder at a time.
      // Bees that only read (Triage, Planner) may run meanwhile: that is planning ahead.
      const project = projects.get(c.projectId);
      // A task that already owns the folder (it took its snapshot) never waits for one planning behind it.
      if (project && this.modeOf(c, project) === 'direct' && !c.baseRef && !this.onlyReads(c)) {
        const owner = this.folderOwner(project, c.id, cells);
        // Only a task that started before this one is ahead of it in line (two planning tasks must not wait for each other).
        const since = (x: Cell) => x.startedAt ?? x.createdAt;
        const ahead = cells.find((o) => o.id !== c.id && o.projectId === c.projectId && this.isAhead(o, project) && (!c.startedAt || since(o) < since(c)));
        if (owner || ahead) {
          // Free folder, but another task is already reading ahead of this one: it goes first.
          const next = this.pipelineFor(c)[c.stageIndex];
          const canPlan = !!owner && !ahead && project.planAhead && !c.baseRef && !!next && this.readsOnly(next);
          if (!canPlan) {
            const by = (owner ?? ahead)!;
            const who = by.workItemId ? '#' + by.workItemId : by.title;
            const note =
              !c.baseRef && c.stageIndex > 0
                ? `Plan ready. Coding starts when the project folder is free (in use by ${who}).`
                : owner
                  ? `Waiting: the project folder is in use by ${who}.${project.planAhead && ahead ? ' Another task is already planning ahead.' : ''}`
                  : `Waiting: ${who} is ahead in line for the project folder.`;
            if (c.note !== note) {
              c.note = note;
              this.save(c);
            }
            continue;
          }
        }
      }
      if (!c.startedAt) {
        if (startedToday >= cfg.maxPerDay) continue;
        startedToday++;
      }
      this.launch(c);
    }
  }

  costToday(): number {
    const today = localDate(this.now());
    return this.store.runs().filter((r) => localDate(new Date(r.startedAt)) === today).reduce((s, r) => s + (r.costUsd || 0), 0);
  }

  /**
   * Look for new work items in projects that pick up on their own (assigned to me, tagged, or a
   * saved query). Projects set to "only when I send it" are skipped. Returns how many cells were added.
   */
  async pickUp(): Promise<number> {
    this.lastPoll = Date.now();
    let added = 0;
    const auto = (x: Project) =>
      x.enabled && x.azureProject && (x.pickUpMode === 'assigned' || (x.pickUpMode === 'tag' && x.tag) || (x.pickUpMode === 'query' && x.queryId));
    for (const p of this.store.projects().filter(auto)) {
      const az = this.d.azure(p);
      if (!az) continue;
      try {
        const items =
          p.pickUpMode === 'assigned'
            ? await az.myWorkItems(p.azureProject, p.pickUpTypes, 50)
            : p.pickUpMode === 'query'
              ? await az.queryWorkItems(p.azureProject, p.queryId)
              : await az.taggedWorkItems(p.azureProject, p.tag, p.pickUpTypes);
        for (const wi of items) {
          if (this.store.hasWorkItem(p.id, wi.id)) continue;
          this.addCell(p.id, wi.title, wi.description + (wi.url ? `\n\nWork item link: ${wi.url}` : ''), wi.id, wi.type, { beeIds: p.defaultBees?.length ? p.defaultBees : undefined });
          added++;
        }
        this.lastPollError = '';
      } catch (e) {
        const msg = `Could not read Azure Boards for ${p.name}: ${(e as Error).message}`;
        if (msg !== this.lastPollError) this.event(null, msg);
        this.lastPollError = msg;
      }
    }
    if (added) this.changed();
    return added;
  }

  addCell(projectId: string, title: string, description: string, workItemId: number | null, kind = 'Task', opts: NewCellOptions = {}): Cell {
    const t = nowIso();
    if (opts.beeIds && opts.beeIds.length > 1) {
      // Chosen bees work in their usual order (Planner before Coder), whatever order they were ticked in.
      const order = new Map(this.store.bees().map((b) => [b.id, b.order]));
      opts = { ...opts, beeIds: [...opts.beeIds].sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99)) };
    }
    const cell: Cell = {
      id: newId('c'),
      projectId,
      workItemId,
      title: title.trim() || 'Untitled task',
      description: description.trim() || '(No description given.)',
      kind,
      status: 'queued',
      stageIndex: 0,
      retries: 0,
      reviewRounds: 0,
      branch: '',
      worktree: '',
      humanNotes: [],
      costUsd: 0,
      createdAt: t,
      updatedAt: t,
      beeIds: opts.beeIds?.length ? opts.beeIds : undefined,
      isBug: opts.isBug ?? (/^bug$/i.test(kind) ? true : null),
      syncBefore: opts.syncBefore,
      depth: opts.depth && opts.depth !== 'auto' ? opts.depth : undefined,
      logTime: opts.logTime?.trim() || undefined,
      beeMode: this.store.getConfig().beeMode ?? 'lead'
    };
    this.save(cell);
    const who = cell.beeIds?.length ? ` for ${this.store.bees().filter((b) => cell.beeIds!.includes(b.id)).map((b) => b.name).join(', ')} only` : '';
    this.event(cell, `added to the hive${who}`);
    return cell;
  }

  private launch(cell: Cell): void {
    const ac = new AbortController();
    this.active.set(cell.id, ac);
    this.runCell(cell.id, ac.signal)
      .catch((e) => {
        const c = this.store.cell(cell.id);
        if (c && c.status === 'running') this.escalate(c, `Something went wrong: ${(e as Error).message}`);
      })
      .finally(() => {
        this.active.delete(cell.id);
        this.changed();
        setTimeout(() => void this.tick(), 500);
      });
  }

  // ---------------- one cell ----------------

  private cellDir(cell: Cell): string {
    const dir = path.join(this.d.dataDir(), 'cells', cell.id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private gateAfter(bee: Bee, cfg: Config): boolean {
    if (cfg.mode === 'full') return false;
    if (cfg.mode === 'manual') return true;
    return bee.gate && cfg.gates.plan;
  }

  private pushGate(cfg: Config): boolean {
    return cfg.mode === 'manual' || (cfg.mode === 'semi' && cfg.gates.push);
  }

  private async runCell(id: string, signal: AbortSignal): Promise<void> {
    let cell = this.store.cell(id);
    if (!cell) return;
    const project = this.store.projects().find((p) => p.id === cell!.projectId);
    if (!project) return this.escalate(cell, 'Its project was removed from AutoHive.');

    cell.status = 'running';
    cell.startedAt ??= nowIso();
    cell.activity = 'Preparing a work folder';
    this.save(cell);

    cell.workMode ??= project.workMode ?? 'separate';
    cell.note = undefined;
    this.save(cell);
    const problem = this.d.preflight?.(project);
    if (problem) return this.escalate(cell, problem);
    if (cell.workMode === 'separate' && !cell.worktree && (cell.syncBefore ?? project.syncBeforeTask) && this.d.sync) {
      // Tasks with their own branch start from the newest server code.
      cell.activity = 'Syncing with the server';
      this.save(cell);
      const r = await this.d.sync(project).catch((e) => ({ ok: false, message: (e as Error).message }));
      this.store.saveProject({ ...project, lastSync: { at: nowIso(), ok: r.ok, message: r.message } });
      this.event(cell, r.ok ? `before starting: ${r.message}` : `could not sync (${r.message}); continuing`);
    }
    if (cell.workMode === 'separate' && !cell.worktree) {
      const tag = cell.workItemId ? String(cell.workItemId) : cell.id.slice(1, 7);
      cell.branch = `autohive/${tag}-${slugify(cell.title, 4)}`;
      cell.worktree = path.join(this.d.dataDir(), 'worktrees', project.id, cell.id);
      await this.d.git.createWorktree(project.repoPath, cell.worktree, cell.branch, project.defaultBranch);
      this.save(cell);
      this.event(cell, `work folder ready on branch ${cell.branch}`);
    }

    for (;;) {
      if (signal.aborted) return this.afterStop(id);
      cell = this.store.cell(id)!;
      if (cell.laterAfterStep && cell.stageIndex > 0) {
        // You asked for Later, letting the bee finish its step: it did. The task waits until its time.
        cell.later = cell.laterAfterStep;
        cell.laterAfterStep = undefined;
        cell.status = 'queued';
        cell.activity = undefined;
        this.save(cell);
        this.event(cell, `postponed ${cell.later.until ? `until ${new Date(cell.later.until).toLocaleString()}` : 'until you bring it back'}`);
        return;
      }
      if (cell.chat) return this.chatTurn(cell, project, signal);
      const bees = this.pipelineFor(cell);
      if (cell.stageIndex >= bees.length) return this.finish(cell, project, bees);
      const bee = bees[cell.stageIndex];
      {
        const limit = this.store.getConfig().maxCostPerTaskUsd;
        const cap = cell.costCap ?? limit;
        if (limit && cap && cell.costUsd >= cap) {
          return this.escalate(
            cell,
            `This task has used $${cell.costUsd.toFixed(2)} of Claude usage, which reaches your limit of $${cap.toFixed(2)} for one task. Click "Allow $${limit.toFixed(2)} more" to let it carry on, or take it over.`,
            { why: `Usage limit reached ($${cell.costUsd.toFixed(2)} of $${cap.toFixed(2)})`, action: 'allowMore' }
          );
        }
      }
      if (this.modeOf(cell, project) === 'direct' && !cell.baseRef && !this.readsOnly(bee)) {
        if (!(await this.claimFolder(cell, project))) return;
        cell = this.store.cell(id)!;
      }
      if (!this.readsOnly(bee) && !cell.roWarned && this.modeOf(cell, project) === 'direct' && project.vcs === 'tfvc' && !project.tfvcServer) {
        // Before the first edit: files the plan names that are read-only (not checked out) would make every edit fail.
        cell.roWarned = true;
        this.save(cell);
        const ro = readOnlyInPlan(this.cellDir(cell), project.repoPath);
        if (ro.length)
          return this.escalate(
            cell,
            `${ro.length === 1 ? `${ro[0]} is` : `${ro.length} files in the plan are`} read-only, so the bees could not change ${ro.length === 1 ? 'it' : 'them'} (in a TFVC server workspace, files must be checked out first). Click "Check out and continue" (AutoHive runs tf checkout for ${ro.length === 1 ? 'it' : 'them'}), or check ${ro.length === 1 ? 'it' : 'them'} out in Visual Studio and click Continue. Files: ${ro.join(', ')}`,
            { why: `${ro.length === 1 ? path.basename(ro[0]) + ' is' : ro.length + ' files are'} read-only`, action: 'checkout', files: ro }
          );
      }
      const res = await this.runBee(cell, bee, project, bees, signal);
      cell = this.store.cell(id)!;
      if (res.stopped) return this.afterStop(id);
      if (res.overBudget) return this.stoppedAtLimit(cell, bee);
      if (res.interrupted) return this.interrupt(cell, 'slept');
      if (res.readOnly?.length) {
        const ro = res.readOnly.map((f) => path.relative(project.repoPath, path.resolve(project.repoPath, f)));
        return this.escalate(
          cell,
          `The ${beeLabel(bee)} could not change ${ro.join(', ')}: ${ro.length === 1 ? 'the file is' : 'the files are'} read-only (in a TFVC server workspace, files must be checked out first). Click "Check out and retry" (AutoHive runs tf checkout), or check ${ro.length === 1 ? 'it' : 'them'} out in Visual Studio and click Retry.`,
          { why: `${ro.length === 1 ? path.basename(ro[0]) + ' is' : ro.length + ' files are'} read-only`, action: 'checkout', files: ro }
        );
      }
      if (res.refused) {
        return this.escalate(
          cell,
          `The ${beeLabel(bee)} tried to use ${res.refused.tool} twice, which AutoHive does not allow ${this.readsOnly(bee) ? 'in this step (it can only read)' : 'for the bees'}, so it was stopped to save usage. ${this.readsOnly(bee) ? 'If a change is needed, Send it to the Coder from the chat. ' : ''}Claude Code said: ${res.refused.detail}`,
          { why: `The ${beeLabel(bee)} was refused ${res.refused.tool} twice`, action: 'retry' }
        );
      }
      const cfg = this.store.getConfig();
      // What the bee learned about the task: bug or requirement, and limits you gave.
      if (cell.isBug == null && res.kind) {
        cell.isBug = res.kind === 'bug';
        this.event(cell, `${beeLabel(bee)}: this is ${cell.isBug ? 'a bug: the bees find the cause before any code change' : 'a new requirement or change'}`);
      }
      if (res.level && (bee.id === 'investigator' || bee.when === 'bugs')) {
        // You said how deep: the bee's level cannot go against it.
        const level = cell.depth === 'full' ? 'complex' : res.level;
        if (level !== cell.level) this.event(cell, `${beeLabel(bee)}: a ${level} bug${res.levelWhy ? ` (${res.levelWhy})` : ''}`);
        cell.level = level;
        cell.levelWhy = res.levelWhy ?? cell.levelWhy;
      }
      if (res.learned?.length) {
        const known = new Set([...(project.notes ?? []).map((n) => n.text.toLowerCase()), ...(cell.learned ?? []).map((l) => l.toLowerCase())]);
        cell.learned = [...(cell.learned ?? []), ...res.learned.filter((l) => !known.has(l.toLowerCase()))].slice(0, 20);
      }
      if (res.limits?.length) {
        const have = new Set((cell.limits ?? []).map((l) => l.toLowerCase()));
        cell.limits = [...(cell.limits ?? []), ...res.limits.filter((l) => !have.has(l.toLowerCase()))];
      }
      const investigating = bee.when === 'bugs' || bee.id === 'investigator';
      const asks = res.outcome === 'failed' ? [] : parseAccess(res.body);
      if (asks.length) {
        // The bee needs another project: you allow it (for this task or always) or not.
        const projects = this.store.projects();
        cell.pendingAccess = [
          ...(cell.pendingAccess ?? []),
          ...asks.map((a) => ({ id: newId('a'), at: nowIso(), bee: bee.name, name: a.name, why: a.why, candidates: findProjectFolders(a.name, projects.filter((x) => x.id !== project.id), this.d.env) }))
        ];
        res.outcome = 'question';
        res.summary = `The ${beeLabel(bee)} asks to read ${asks.map((a) => a.name).join(' and ')}.`;
      }
      if (res.outcome === 'question' || (investigating && res.outcome === 'done')) {
        // Questions and investigation rounds are a conversation: keep the bee's side of it.
        cell.thread = [...(cell.thread ?? []), { id: newId('m'), at: nowIso(), from: 'bee', bee: bee.name, text: investigating ? res.body : (res.question ?? res.summary) }];
      }
      const edits = bees.some((b) => b.tools.includes('edit'));

      switch (res.outcome) {
        case 'done':
          cell.retries = 0;
          if (bee.outcomes.includes('changes')) cell.reviewNotes = undefined;
          if (investigating && (cell.level === 'simple' || cell.level === 'medium') && /^##\s*The fix\b/im.test(res.body)) {
            cell.fixReady = true;
            // A simple bug: the cause and the fix are clear. In Manual mode you click Fix it; otherwise the Coder starts.
            if (cfg.mode === 'manual') {
              cell.status = 'approval';
              cell.approvalKind = 'quickfix';
              cell.activity = undefined;
              cell.note = `Cause found, with the fix: ${res.summary}`;
              this.save(cell);
              this.event(cell, `${beeLabel(bee)} found the cause and the fix; waiting for you: Fix it`);
              return;
            }
            this.decide(cell, 'fix', 'Fix it (a simple bug: the bees went straight on).');
            cell.stageIndex++;
            this.save(cell);
            this.event(cell, `${beeLabel(bee)} found the cause and the fix: ${res.summary}`);
            continue;
          }
          if (investigating) {
            // The root cause is found: whether to fix it in code is always your decision.
            cell.status = 'approval';
            cell.approvalKind = 'rootcause';
            cell.activity = undefined;
            cell.note = `Root cause found: ${res.summary}`;
            this.save(cell);
            this.event(cell, `${beeLabel(bee)} confirmed the root cause; waiting for you: fix it, or finish without a code change`);
            return;
          }
          if (this.gateAfter(bee, cfg)) {
            cell.status = 'approval';
            cell.approvalKind = 'stage';
            cell.activity = undefined;
            cell.note = `${beeLabel(bee)} finished: ${res.summary}`;
            this.save(cell);
            this.event(cell, `${beeLabel(bee)} finished and is waiting for your OK`);
            return;
          }
          cell.stageIndex++;
          this.save(cell);
          this.event(cell, `${beeLabel(bee)} done: ${res.summary}`);
          continue;
        case 'changes': {
          if (!edits) {
            // A review on its own: its findings are the answer.
            cell.stageIndex = bees.length;
            this.save(cell);
            this.event(cell, `${beeLabel(bee)} finished its review`);
            continue;
          }
          cell.reviewRounds++;
          if (cell.reviewRounds > bee.maxRetries) return this.escalate(cell, `The ${beeLabel(bee)} still found problems after ${cell.reviewRounds} rounds: ${res.summary}`);
          const coder = bees.findIndex((b) => b.tools.includes('edit'));
          cell.reviewNotes = res.body.slice(-6000);
          cell.stageIndex = coder >= 0 ? coder : cell.stageIndex;
          this.save(cell);
          this.event(cell, `${beeLabel(bee)} sent it back for changes (round ${cell.reviewRounds})`);
          continue;
        }
        case 'question':
          cell.status = 'question';
          cell.question = investigating ? res.summary : (res.question ?? res.summary);
          cell.activity = undefined;
          this.save(cell);
          this.event(cell, `${beeLabel(bee)} has a question for you`);
          return;
        case 'too_large':
          return this.escalate(cell, `${beeLabel(bee)} says this is too large for one pull request: ${res.summary}`);
        default: {
          if (/not logged in|please run \/login|authentication error|invalid api key|oauth token|credit balance is too low/i.test(res.summary + ' ' + res.body.slice(0, 500))) {
            // Retrying cannot fix a sign-in problem: stop and say how to fix it.
            return this.escalate(
              cell,
              'Claude Code is not signed in for AutoHive. Open Command Prompt, run your Claude Code (see Settings → Connections for its path), type /login, sign in with your Claude account, then click Retry.',
              { why: 'Claude Code is not signed in', action: 'retry' }
            );
          }
          cell.retries++;
          if (cell.retries > bee.maxRetries) return this.escalate(cell, `${beeLabel(bee)} could not finish after ${cell.retries} tries: ${res.summary}`);
          this.save(cell);
          this.event(cell, `${beeLabel(bee)} failed (${res.summary}); trying again (${cell.retries} of ${bee.maxRetries})`);
        }
      }
    }
  }

  /**
   * The bees' work broke off (AutoHive closed, or the PC slept). Semi/Full auto: it carries on by
   * itself. Manual: it waits for Continue. Never counted as a failed try.
   */
  private interrupt(c: Cell, why: 'closed' | 'slept'): void {
    c.interrupted = why;
    c.activity = undefined;
    const at = new Date(c.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const text = why === 'slept' ? 'Interrupted when the PC slept' : `Interrupted when AutoHive closed at ${at}`;
    // A run that was going counts as stopped, not failed.
    const last = this.store.runs(c.id).at(-1);
    if (last && !last.endedAt) this.store.saveRun({ ...last, endedAt: nowIso(), outcome: 'stopped', summary: text, interrupted: true });
    if (this.store.getConfig().mode === 'manual') {
      this.escalate(c, `${text}. The bee carries on where it stopped, in the same conversation, when you click Continue. Files it changed are still there.`, { why: text, action: 'continue' });
      return;
    }
    c.status = 'queued';
    this.save(c);
    this.event(c, `${text.toLowerCase()}; it carries on where it stopped`);
  }

  /** The PC woke up: tasks whose bee broke while it slept carry on (see interrupt). */
  onWake(): void {
    setTimeout(() => void this.tick(), 1500);
  }

  private afterStop(id: string): void {
    const c = this.store.cell(id);
    if (c?.stopAsked) {
      c.stopAsked = undefined;
      if (!c.later && !c.removedFrom) return this.stoppedByYou(c);
    }
    if (c && c.status === 'running') {
      c.status = 'queued';
      c.activity = undefined;
      // Stopped by you (Later or Remove): the bee carries on in the same conversation later, no try used.
      if (c.later || c.removedFrom) c.interrupted = 'closed';
      this.save(c);
      this.event(c, 'stopped; it will continue from the same step');
    }
  }

  private async runBee(
    cell: Cell,
    bee: Bee,
    project: Project,
    bees: Bee[],
    signal: AbortSignal,
    chatTurn = false
  ): Promise<ParsedResult & { stopped: boolean; interrupted?: boolean; refused?: { tool: string; detail: string }; readOnly?: string[]; overBudget?: boolean }> {
    const dir = this.cellDir(cell);
    const logs = path.join(this.d.dataDir(), 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const n = this.store.runs(cell.id).filter((r) => r.beeId === bee.id).length + 1;
    const run = {
      id: newId('r'),
      cellId: cell.id,
      beeId: bee.id,
      beeName: bee.step ? `${bee.name} (${bee.step})` : bee.name,
      startedAt: nowIso(),
      costUsd: 0,
      logFile: path.join(logs, `${cell.id}-${bee.id}-${n}.jsonl`),
      outputFile: '',
      stage: chatTurn ? undefined : cell.stageIndex,
      notesAt: cell.humanNotes.length,
      threadAt: (cell.thread ?? []).length
    } as Run;
    if (chatTurn) run.stage = cell.stageIndex;
    // Each run keeps its own answer (investigation rounds, redo after changes); the step file holds the latest for later bees.
    const stageFile = path.join(dir, `${String(cell.stageIndex + 1).padStart(2, '0')}-${bee.id}.md`);
    run.outputFile = path.join(dir, `run-${run.id}.md`);
    this.store.saveRun(run);
    cell.activity = `${beeLabel(bee)} is starting`;
    this.save(cell);
    this.event(cell, `${beeLabel(bee)} started`);

    fs.writeFileSync(path.join(dir, 'task.md'), `# ${cell.title}\n\n${cell.description}\n`);
    const previous = bees
      .slice(0, cell.stageIndex)
      .map((b, i) => ({ bee: b.name, file: path.join(dir, `${String(i + 1).padStart(2, '0')}-${b.id}.md`) }))
      .filter((p) => fs.existsSync(p.file));
    const direct = this.modeOf(cell, project) === 'direct';
    // Your own edits since the last bee (or a Get Latest) are not the bees': set them apart first.
    if (direct && cell.baseRef) await this.settleFolder(cell, project, new Set(), `before the ${beeLabel(bee)}`).catch((e) => this.event(cell, `could not sort out outside changes: ${(e as Error).message}`));
    if (direct && cell.stageIndex > 0 && cell.baseRef) {
      // In the project folder there is no branch to diff against: give later bees the changes so far.
      const t = await this.tracker(cell, project);
      const diffFile = path.join(dir, 'changes.diff');
      fs.writeFileSync(diffFile, (await t.patch(cell.baseRef)) || '(No changes yet.)');
      previous.push({ bee: 'All changes so far (diff)', file: diffFile });
    }
    const attDir = path.join(dir, 'attachments');
    const attachments = (this.store.cell(cell.id)?.attachments ?? []).map((a) => ({
      name: a.name,
      kind: a.kind,
      path: path.join(attDir, a.file),
      textPath: a.textFile ? path.join(attDir, a.textFile) : undefined,
      errors: a.errors ? path.join(attDir, a.errors.file) : undefined,
      env: a.env
    }));
    const configDiff = fs.existsSync(path.join(attDir, 'config-diff.md')) ? path.join(attDir, 'config-diff.md') : undefined;
    const cfgNow = this.store.getConfig();
    const rules = rulesForProject(project, cfgNow.rules ?? [], [bee.id, ...(bee.from ? [bee.from] : [])], cfgNow.builtInRules).map((r) => r.text);
    const related = this.d.related ? await this.d.related(cell).catch(() => []) : [];
    const tfPath = this.d.tf?.() ?? null;
    const serverWs = direct && project.vcs === 'tfvc' && !!project.tfvcServer && !this.readsOnly(bee) && !!tfPath;
    const folder = cell.worktree || project.repoPath;
    const others = otherProjects(cell, project, this.store.projects(), cfgNow);
    const ctx = {
      bee,
      cell,
      project,
      stageNumber: cell.stageIndex + 1,
      stageCount: bees.length,
      previous,
      reviewNotes: cell.reviewNotes,
      direct,
      attachments,
      configDiff,
      rules,
      thread: cell.thread,
      tfvc: project.vcs === 'tfvc',
      notes: (project.notes ?? []).map((n) => n.text),
      related,
      folder,
      others,
      canAskAccess: !!bee.tools.includes('read'),
      chatTurn,
      taskDir: dir,
      interrupted: cell.interrupted
    };
    fs.writeFileSync(run.logFile.replace(/\.jsonl$/, '.rules.json'), JSON.stringify(rules));

    // Each bee keeps one Claude Code conversation for the task: the next turn carries on where it left off.
    // The Lead bee's steps share one conversation; other bees keep their own.
    const key = bee.session ?? bee.id;
    const known = cell.sessions?.[key];
    const since = { thread: (cell.thread ?? []).length, notes: cell.humanNotes.length, step: bee.id };
    // Where things were just before this turn, so an edited message or a redone step can go back to it:
    // the folder (snapshot or commit) and a copy of the conversation.
    run.sessionKey = key;
    run.sessionSince = known ? { thread: known.thread, notes: known.notes, step: known.step } : undefined;
    try {
      if (direct && cell.baseRef) run.beforeRef = (this.store.cell(cell.id) ?? cell).lastRef ?? cell.baseRef;
      else if (!direct && cell.worktree) run.beforeRef = await (await this.tracker(cell, project)).head();
    } catch {
      /* without it, an edit undoes the bees' files from the start of the task */
    }
    if (known?.id) {
      const copy = path.join(dir, 'sessions', `${run.id}.jsonl`);
      if (copySession(known.id, copy, this.d.claudeEnv)) {
        run.sessionCopy = copy;
        pruneCopies(path.join(dir, 'sessions'));
      }
    }
    this.store.saveRun(run);
    let lastSave = 0;
    // What is left of the task's and the day's usage limits: the bee is stopped there, even mid-step.
    const room = this.usageRoom(cell);
    const family = modelFamily(bee.model);
    const factor = this.store.getKv<Record<string, number>>('costFactor', {})[family] ?? 1;
    const price = { input: BASE_PRICES[family].input * factor, output: BASE_PRICES[family].output * factor };
    const runOnce = (resume: boolean, sessionId: string) =>
      this.d.runner.run({
        claude: this.d.claudePath() || 'claude',
        cwd: folder,
        prompt: resume && known ? followUpPrompt({ ...ctx, since: known }) : buildPrompt(ctx),
        model: bee.model,
        allowedTools: toolRules(bee.tools, project),
        addDirs: [dir, ...others.map((o) => o.path)],
        timeoutMs: bee.timeoutMin * 60_000,
        logFile: run.logFile,
        signal,
        // Other projects stay read only; a server workspace checks files out before an edit.
        settings: beeHookSettings({ tfPath: serverWs ? tfPath : null, writeRoots: others.length && !this.readsOnly(bee) ? [folder, dir] : undefined }),
        session: { id: sessionId, resume },
        maxCostUsd: room === null ? undefined : room,
        price,
        onActivity: (text) => {
          const c = this.store.cell(cell.id);
          if (!c || c.status !== 'running') return;
          c.activity = `${beeLabel(bee)}: ${text}`;
          // Activity changes often; save at most every 2 seconds.
          if (Date.now() - lastSave > 2000) {
            lastSave = Date.now();
            this.save(c);
          }
        }
      });
    let sessionId = known?.id ?? randomUUID();
    {
      // Saved before the run, so a run that breaks off (AutoHive closed, PC slept) carries on in the same conversation.
      const c = this.store.cell(cell.id);
      if (c) {
        c.sessions = { ...(c.sessions ?? {}), [key]: { ...(known ?? { thread: 0, notes: 0 }), id: sessionId, open: true } };
        this.save(c);
        cell.sessions = c.sessions;
      }
    }
    let r = await runOnce(!!known, sessionId);
    if (r.sessionMissing && !r.stopped) {
      // Claude Code no longer has the conversation (cleared, or another PC): start a new one with the whole task.
      this.event(cell, `${beeLabel(bee)}: its earlier conversation was gone; starting a new one with the whole task`);
      sessionId = randomUUID();
      const again = await runOnce(false, sessionId);
      r = { ...again, costUsd: again.costUsd + r.costUsd };
    }
    // The estimate learns from Claude Code's real totals, so the limit holds closely next time.
    if (!r.overBudget && !r.stopped && r.estimatedUsd && r.estimatedUsd > 0.01 && r.costUsd > 0.01) {
      const all = this.store.getKv<Record<string, number>>('costFactor', {});
      const next = (all[family] ?? 1) * (0.5 + 0.5 * (r.costUsd / r.estimatedUsd));
      this.store.setKv('costFactor', { ...all, [family]: Math.min(3, Math.max(0.05, next)) });
    }
    const halted = r.stopped || !!r.overBudget;
    {
      const c = this.store.cell(cell.id);
      if (c && !r.stopped) {
        c.sessions = { ...(c.sessions ?? {}), [key]: { id: sessionId, ...since } };
        if (!r.interrupted) c.interrupted = undefined;
        const reads = readsInOthers(r.tools, others);
        if (reads.length) {
          const all = new Map((c.otherReads ?? []).map((o) => [o.name, new Set(o.files)]));
          for (const x of reads) {
            all.set(x.name, new Set([...(all.get(x.name) ?? []), ...x.files]));
            this.event(c, `${beeLabel(bee)} read ${x.name}${x.files.length ? `: ${x.files.slice(0, 6).join(', ')}${x.files.length > 6 ? '…' : ''}` : ''}`);
          }
          c.otherReads = [...all].map(([name, files]) => ({ name, files: [...files].slice(0, 40) }));
        }
        this.save(c);
        cell.sessions = c.sessions;
      }
    }

    if (direct && cell.baseRef) {
      await this.settleFolder(cell, project, touchedFiles(r.tools, folder), `after the ${beeLabel(bee)}`).catch((e) =>
        this.event(cell, `could not sort out the bee's changes: ${(e as Error).message}`)
      );
      if (serverWs) {
        // Server workspace: files the bees created become pending adds, so they show in Pending Changes too.
        const fresh = this.store.cell(cell.id) ?? cell;
        const t = await this.tracker(fresh, project);
        const added = (await t.list(fresh.baseRef!)).filter((f) => f.status === 'added').map((f) => f.path);
        if (added.length) {
          const r2 = await tfAdd(tfPath!, project.repoPath, added).catch((e) => ({ ok: false, message: (e as Error).message }));
          this.event(fresh, r2.ok ? r2.message : `could not add new files in TFVC: ${r2.message}`);
        }
      }
    }
    const parsed: ParsedResult = r.timedOut
      ? { outcome: 'failed', summary: `ran out of time (${bee.timeoutMin} minutes)`, body: r.text }
      : parseResult(r.text, r.isError, bee.outcomes);
    let chatOnly = false;
    if (!halted) {
      const answer = parsed.body || r.text || '(The bee gave no written answer.)';
      fs.writeFileSync(run.outputFile, answer);
      // A chat reply replaces the step's answer only when it gives the updated version (a new root cause, fix or plan).
      chatOnly = chatTurn && !/```autohive-options|^##\s*(Root cause|The fix|Plan|Chosen approach)\b/im.test(answer);
      if (!chatOnly) fs.writeFileSync(stageFile, answer);
    }

    if (!direct && !halted && bee.tools.includes('edit') && parsed.outcome !== 'failed') {
      await this.d.git.commitAll(cell.worktree, `AutoHive ${bee.name}: ${cell.workItemId ? '#' + cell.workItemId + ' ' : ''}${cell.title}`.slice(0, 200)).catch((e) => {
        this.event(cell, `could not commit the ${beeLabel(bee)}'s changes: ${(e as Error).message}`);
      });
    }

    const c = this.store.cell(cell.id)!;
    c.costUsd += r.costUsd;
    c.activity = undefined;
    this.save(c);
    // Files the bee says it created by mistake: removed, but only ones the bees created in this task.
    if (direct && c.baseRef && parsed.remove?.length && !halted) await this.removeStray(c, project, parsed.remove, bee).catch((e) => this.event(c, `could not remove files: ${(e as Error).message}`));
    this.store.saveRun({
      ...run,
      endedAt: nowIso(),
      outcome: halted ? 'stopped' : r.interrupted ? 'stopped' : r.timedOut ? 'timeout' : parsed.outcome,
      summary: r.overBudget ? `Stopped at the usage limit (about $${r.costUsd.toFixed(2)})` : r.interrupted ? 'Interrupted (the PC slept)' : parsed.summary,
      costUsd: r.costUsd,
      chat: chatOnly || undefined,
      updated: (chatTurn && !chatOnly && !halted) || undefined,
      interrupted: r.interrupted
    });
    return { ...parsed, stopped: r.stopped, interrupted: r.interrupted, refused: r.refused, readOnly: r.readOnly, overBudget: r.overBudget };
  }

  /** Remove files a bee created in the project by mistake. Never a file that was there before the task. */
  private async removeStray(c: Cell, project: Project, files: string[], bee: Bee): Promise<void> {
    const t = await this.tracker(c, project);
    const added = new Set((await t.list(c.baseRef!)).filter((f) => f.status === 'added').map((f) => f.path.replace(/\\/g, '/').toLowerCase()));
    const rel = (f: string) => path.relative(project.repoPath, path.resolve(project.repoPath, f)).replace(/\\/g, '/');
    const ok = files.map(rel).filter((f) => !f.startsWith('..') && added.has(f.toLowerCase()));
    if (!ok.length) return;
    await t.undo(c.baseRef!, ok);
    // Folders left empty by that (e.g. a "Claude outputs" folder the bee made) go too.
    for (const f of ok) {
      let d = path.dirname(path.join(project.repoPath, f));
      while (d.length > project.repoPath.length && fs.existsSync(d) && fs.readdirSync(d).length === 0) {
        fs.rmdirSync(d);
        d = path.dirname(d);
      }
    }
    c.beeFiles = (c.beeFiles ?? []).filter((x) => !ok.includes(x.replace(/\\/g, '/')));
    this.save(c);
    this.event(c, `removed ${ok.length} file${ok.length === 1 ? '' : 's'} the ${beeLabel(bee)} created by mistake: ${ok.join(', ')}`);
  }

  /** You wrote while the task was waiting: the bee you were talking with answers, then the task waits as before. */
  private async chatTurn(cell: Cell, project: Project, signal: AbortSignal): Promise<void> {
    const ch = cell.chat!;
    const bee = this.pipelineFor(cell).find((b) => b.id === ch.beeId) ?? this.store.bees().find((b) => b.id === ch.beeId);
    const restore = (c: Cell, status: CellStatus = ch.status) => {
      c.status = status;
      c.approvalKind = status === 'approval' ? ch.approvalKind : undefined;
      c.note = ch.note;
      c.question = status === 'question' ? c.question ?? ch.question : undefined;
      c.activity = undefined;
      c.chat = undefined;
    };
    if (!bee) {
      restore(cell);
      this.save(cell);
      return;
    }
    const bees = this.pipelineFor(cell);
    const res = await this.runBee(cell, bee, project, bees, signal, true);
    if (res.stopped) return this.afterStop(cell.id);
    if (res.overBudget) {
      const c0 = this.store.cell(cell.id)!;
      restore(c0);
      return this.stoppedAtLimit(c0, bee);
    }
    const c = this.store.cell(cell.id)!;
    const asks = res.outcome === 'failed' ? [] : parseAccess(res.body);
    if (asks.length) {
      const projects = this.store.projects();
      c.pendingAccess = [
        ...(c.pendingAccess ?? []),
        ...asks.map((a) => ({ id: newId('a'), at: nowIso(), bee: bee.name, name: a.name, why: a.why, candidates: findProjectFolders(a.name, projects.filter((x) => x.id !== cell.projectId), this.d.env) }))
      ];
    }
    if (res.outcome === 'failed') {
      restore(c);
      this.save(c);
      this.event(c, `${beeLabel(bee)} could not answer you (${res.summary})`);
      return;
    }
    c.thread = [
      ...(c.thread ?? []),
      { id: newId('m'), at: nowIso(), from: 'bee', bee: beeLabel(bee), text: res.body || res.summary, toCoder: (res.forCoder && this.readsOnly(bee)) || undefined }
    ];
    if (res.limits?.length) {
      const have = new Set((c.limits ?? []).map((l) => l.toLowerCase()));
      c.limits = [...(c.limits ?? []), ...res.limits.filter((l) => !have.has(l.toLowerCase()))];
    }
    const asking = res.outcome === 'question' || asks.length > 0;
    restore(c, asking ? 'question' : ch.status);
    if (asking) {
      c.question = asks.length ? `The ${beeLabel(bee)} asks to read ${asks.map((a) => a.name).join(' and ')}.` : res.question ?? res.summary;
      // An answer to this question carries on from the same step.
      c.approvalKind = undefined;
    }
    this.save(c);
    this.event(c, `${beeLabel(bee)} answered you`);
  }

  /**
   * Write to the bees at any time, like a chat. Waiting for an answer: it is the answer. Waiting for
   * your OK or finished: the bee you were talking with answers. Working: it goes in the bee's next turn.
   */
  chat(id: string, text: string, files: string[] = []): void {
    const c = this.mustGet(id);
    const t = text.trim();
    if (!t && !files.length) throw new Error('Write a message first.');
    if (['merged', 'handed', 'cancelled'].includes(c.status)) throw new Error('This task is finished, so the bees can no longer answer. Start a new task to carry on.');
    if (c.status === 'question') return this.answer(id, t, files);
    const msg: ThreadMessage = { id: newId('m'), at: nowIso(), from: 'you' as const, text: t, files: files.length ? files : undefined, stage: c.stageIndex };
    c.thread = [...(c.thread ?? []), msg];
    if (c.status === 'running' || c.status === 'queued') {
      msg.via = 'note';
      msg.noteAt = c.humanNotes.length;
      c.humanNotes.push(`Message: ${t}`);
      this.save(c);
      this.event(c, 'your message goes to the bee in its next turn');
      return;
    }
    // Waiting for you (an OK, a decision, help, or review): the bee you were talking with answers.
    const all = this.store.runs(c.id).filter((r) => !r.ask && !r.dropped);
    const runs = all.filter((r) => r.beeId !== 'reporter' && r.beeId !== 'triage');
    const beeId = runs.at(-1)?.beeId ?? all.at(-1)?.beeId;
    if (!beeId) {
      c.humanNotes.push(`Message: ${t}`);
      this.save(c);
      return;
    }
    c.chat = { status: c.status, approvalKind: c.approvalKind, note: c.note, question: c.question, beeId };
    msg.via = 'chat';
    msg.wait = { ...c.chat };
    c.status = 'queued';
    c.withBees = nowIso();
    this.save(c);
    this.event(c, 'you wrote to the bees; they answer, then the task waits as before');
    setTimeout(() => void this.tick(), 200);
  }

  /**
   * "Send to the Coder": a change you asked a reading bee for goes to the bee that changes code
   * (the Coder, or the Lead's Code step), with your words, skipping the steps in between.
   */
  sendToCoder(id: string, text: string): void {
    const c = this.mustGet(id);
    if (['merged', 'handed', 'cancelled'].includes(c.status)) throw new Error('This task is finished.');
    if (c.status === 'running') throw new Error('A bee is working on this task right now: send it when it stops.');
    const line = this.pipelineFor(c);
    const at = line.findIndex((b) => b.tools.includes('edit'));
    if (at < 0) throw new Error('No bee in this task changes code. Add the Coder bee, or start a new task.');
    const t = text.trim();
    c.humanNotes.push(`Make this change: ${t}`);
    this.decide(c, 'changes', `Sent to the ${beeLabel(line[at])}: ${t}`);
    c.stageIndex = at;
    c.pendingAccess = undefined;
    c.retries = 0;
    if (c.status === 'honey') {
      c.pushApproved = false;
      c.reviewRounds = 0;
      c.finishedAt = undefined;
    }
    this.requeue(c, `you sent a change to the ${beeLabel(line[at])}`);
  }

  /** "This is simple, just fix it" or "Investigate fully": the Investigator goes again with that in mind. */
  setDepth(id: string, depth: Depth): void {
    const c = this.mustGet(id);
    if (['merged', 'handed', 'cancelled', 'honey'].includes(c.status)) throw new Error('This task is past the investigation.');
    c.depth = depth === 'auto' ? undefined : depth;
    c.isBug = true;
    if (depth === 'full') {
      c.level = 'complex';
      c.fixReady = false;
    } else if (depth === 'quick') c.level = undefined;
    const say = depth === 'quick' ? 'This is a simple bug: give me the cause and the fix now, without more checks.' : depth === 'full' ? 'Investigate this fully, as a complex bug.' : '';
    if (say) {
      c.thread = [...(c.thread ?? []), { id: newId('m'), at: nowIso(), from: 'you', text: say }];
      this.decide(c, 'hint', say);
    }
    if (c.status === 'running' || c.status === 'queued') {
      if (say) c.humanNotes.push(say);
      this.save(c);
      this.event(c, depth === 'quick' ? 'you said this is simple; the bees will go straight to the fix' : 'you asked for a full investigation');
      return;
    }
    const at = this.pipelineFor(c).findIndex((b) => b.id === 'investigator' || b.when === 'bugs');
    if (at >= 0) c.stageIndex = at;
    c.retries = 0;
    c.pendingAccess = undefined;
    this.requeue(c, depth === 'quick' ? 'you said this is simple: the Investigator gives the cause and the fix' : 'you asked for a full investigation');
  }

  /** Your answer to a bee's request to read another project. */
  grantAccess(id: string, requestId: string, answer: 'task' | 'always' | 'deny', folder?: string, name?: string): void {
    const c = this.mustGet(id);
    const req = (c.pendingAccess ?? []).find((r) => r.id === requestId);
    if (!req) throw new Error('That request was already answered.');
    let say: string;
    if (answer === 'deny') {
      say = `No, you cannot read ${req.name}. Carry on without it and write what you could not see as an assumption.`;
    } else {
      if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('Choose the folder of that project first.');
      const label = (name ?? '').trim() || req.name;
      c.access = [...(c.access ?? []).filter((a) => path.resolve(a.path).toLowerCase() !== path.resolve(folder).toLowerCase()), { name: label, path: folder }];
      if (answer === 'always') {
        const project = this.store.projects().find((p) => p.id === c.projectId);
        if (project) {
          const asProject = this.store.projects().find((p) => path.resolve(p.repoPath).toLowerCase() === path.resolve(folder).toLowerCase());
          const connected = (project.connected ?? []).filter((x) => path.resolve(x.path || '').toLowerCase() !== path.resolve(folder).toLowerCase() && x.projectId !== asProject?.id);
          this.store.saveProject({ ...project, connected: [...connected, { projectId: asProject?.id, name: asProject?.name ?? label, path: folder, how: 'api' }] });
        }
      }
      say = `Yes, you may read ${label} at ${folder} (read only).`;
    }
    c.pendingAccess = (c.pendingAccess ?? []).filter((r) => r.id !== requestId);
    c.thread = [...(c.thread ?? []), { id: newId('m'), at: nowIso(), from: 'you', text: say }];
    this.decide(c, 'answer', say);
    this.event(c, answer === 'deny' ? `you did not allow reading ${req.name}` : `you allowed reading ${name || req.name}${answer === 'always' ? ' (always, for this project)' : ' for this task'}`);
    if (c.pendingAccess.length) {
      this.save(c);
      return;
    }
    c.retries = 0;
    this.requeue(c, 'the bee carries on');
  }

  private async finish(cell: Cell, project: Project, bees: Bee[] = this.pipelineFor(cell)): Promise<void> {
    if (!bees.some((b) => b.tools.includes('edit')) || (this.modeOf(cell, project) === 'direct' && !cell.baseRef)) {
      // Only reading bees worked on it: their answer is the honey. Nothing in your code changed.
      cell.status = 'honey';
      cell.activity = undefined;
      cell.finishedAt = nowIso();
      cell.note = `The answer is ready (${[...new Set(bees.map((b) => b.step ?? b.name))].join(', ')}). Nothing in your code changed.`;
      this.save(cell);
      this.event(cell, 'answer ready; no code changed');
      return;
    }
    if (this.modeOf(cell, project) === 'direct') {
      const t = await this.tracker(cell, project);
      const changes = await t.list(cell.baseRef!);
      if (!changes.length) return this.escalate(cell, 'The bees finished, but nothing changed in the project folder.');
      const how = project.vcs === 'tfvc' ? 'check them in from Visual Studio' : project.vcs === 'git' ? 'commit them yourself' : 'keep them';
      cell.status = 'honey';
      cell.activity = undefined;
      cell.finishedAt = nowIso();
      cell.note = `${changes.length} file${changes.length === 1 ? '' : 's'} changed in your folder. Review the changes, undo any you do not want, then ${how}.`;
      this.save(cell);
      this.event(cell, `honey ready: ${changes.length} files changed in the project folder`);
      return;
    }
    const cfg = this.store.getConfig();
    if (this.pushGate(cfg) && !cell.pushApproved) {
      cell.status = 'approval';
      cell.approvalKind = 'push';
      cell.activity = undefined;
      cell.note = 'All bees are done. Approve to push the branch and open the pull request.';
      this.save(cell);
      this.event(cell, 'ready to push, waiting for your OK');
      return;
    }
    cell.activity = 'Pushing the branch';
    this.save(cell);
    await this.d.git.commitAll(cell.worktree, `AutoHive: ${cell.title}`.slice(0, 200)).catch(() => false);
    const changed = await this.d.git.changedFiles(cell.worktree, project.defaultBranch);
    if (!changed.length) return this.escalate(cell, 'The bees finished, but there are no code changes on the branch.');
    await this.d.git.push(cell.worktree, cell.branch);
    this.event(cell, `branch ${cell.branch} pushed (${changed.length} files changed)`);

    const az = this.d.azure(project);
    if (az && project.azureProject && project.azureRepoId) {
      const dir = this.cellDir(cell);
      const reporter = fs.readdirSync(dir).filter((f) => /-reporter\.md$/.test(f)).sort().pop();
      const description = reporter ? fs.readFileSync(path.join(dir, reporter), 'utf8') : `Made by AutoHive.\n\n${cell.description}`;
      const existing = await az.findPullRequest(project.azureProject, project.azureRepoId, cell.branch).catch(() => null);
      const pr =
        existing ??
        (await az.createPullRequest(project.azureProject, project.azureRepoId, {
          branch: cell.branch,
          target: project.defaultBranch,
          title: `${cell.workItemId ? `#${cell.workItemId} ` : ''}${cell.title}`,
          description,
          workItemId: cell.workItemId,
          draft: false
        }));
      cell.prId = pr.id;
      cell.prUrl = pr.url;
    }
    cell.status = 'honey';
    cell.activity = undefined;
    cell.finishedAt = nowIso();
    cell.note = cell.prUrl ? 'Pull request ready for your review.' : `Branch ${cell.branch} pushed. Open a pull request for it in Azure Repos.`;
    this.save(cell);
    this.event(cell, cell.prUrl ? 'honey ready: pull request opened' : 'honey ready: branch pushed');
  }

  /**
   * Post a comment on the cell's work item. Only ever called when the developer clicks
   * "Send as comment": AutoHive writes nothing on work items by itself.
   */
  async postComment(id: string, text: string): Promise<void> {
    const c = this.mustGet(id);
    if (!text.trim()) throw new Error('The comment is empty.');
    if (!c.workItemId) throw new Error('This task is not linked to a work item.');
    const project = this.store.projects().find((p) => p.id === c.projectId);
    if (!project?.azureProject) throw new Error('Link the project to Azure DevOps first (Projects → Edit).');
    const az = this.d.azure(project);
    if (!az) throw new Error('Connect Azure DevOps first (Settings → Connections).');
    await az.comment(project.azureProject, c.workItemId, text.trim());
    const fresh = this.mustGet(id);
    fresh.comments = [...(fresh.comments ?? []), { at: nowIso(), text: text.trim() }];
    this.save(fresh);
    this.event(fresh, 'you posted a comment on the work item');
  }

  private escalate(cell: Cell, why: string, stop?: { why: string; action?: StopAction; files?: string[] }): void {
    cell.status = 'escalated';
    cell.activity = undefined;
    cell.note = why;
    cell.stop = stop ?? { why: shortReason(why), action: 'retry' };
    this.save(cell);
    this.event(cell, `needs you: ${cell.stop.why}`);
  }

  // ---------------- the beekeeper's decisions ----------------

  private mustGet(id: string): Cell {
    const c = this.store.cell(id);
    if (!c) throw new Error('That cell no longer exists.');
    return c;
  }
  private requeue(c: Cell, text: string): void {
    c.withBees = nowIso();
    c.status = 'queued';
    c.question = undefined;
    c.note = undefined;
    c.approvalKind = undefined;
    c.stop = undefined;
    this.save(c);
    this.event(c, text);
    setTimeout(() => void this.tick(), 200);
  }

  /** Keep a decision with the bee step it belongs to (the latest run). */
  private decide(c: Cell, kind: Decision['kind'], text: string): void {
    const run = this.store.runs(c.id).at(-1);
    c.decisions = [...(c.decisions ?? []), { at: nowIso(), runId: run?.id, bee: run?.beeName ?? '', kind, text: text.trim() }];
  }

  approve(id: string, note?: string, choice?: string): void {
    const c = this.mustGet(id);
    if (c.status !== 'approval') throw new Error('This cell is not waiting for approval.');
    if (note?.trim()) c.humanNotes.push(note.trim());
    if (c.approvalKind === 'rootcause' || c.approvalKind === 'quickfix') this.decide(c, 'fix', note?.trim() ? `Fix it in code. ${note.trim()}` : 'Fix it in code.');
    else if (choice) this.decide(c, 'option', `${choice}${note?.trim() ? `. ${note.trim()}` : ''}`);
    else this.decide(c, 'approved', note?.trim() || 'Approved');
    if (c.approvalKind === 'push') c.pushApproved = true;
    else c.stageIndex++;
    this.requeue(
      c,
      c.approvalKind === 'quickfix' ? 'you clicked Fix it; the Coder makes the fix' : c.approvalKind === 'rootcause' ? 'you chose to fix it in code; the next bee proposes the fix' : 'approved by you'
    );
  }

  /** The investigation found the cause and no code change is needed: finish with the report. */
  async finishNoCode(id: string, note?: string): Promise<void> {
    const c = this.mustGet(id);
    if (c.status !== 'approval' || (c.approvalKind !== 'rootcause' && c.approvalKind !== 'quickfix')) throw new Error('This task is not waiting for a decision on the root cause.');
    this.decide(c, 'no-code', note?.trim() ? `No code change. ${note.trim()}` : 'No code change needed.');
    c.approvalKind = undefined;
    c.note = `Finished without a code change. ${note?.trim() ?? ''}`.trim();
    await this.closeSnapshot(c);
    c.status = 'merged';
    c.finishedAt = nowIso();
    this.save(c);
    this.event(c, 'finished without a code change (root cause explained)');
    await this.cleanup(c);
  }

  answer(id: string, text: string, files: string[] = []): void {
    const c = this.mustGet(id);
    // Answering in words while a request to read another project is open: the bee goes on without it.
    c.pendingAccess = undefined;
    const noteAt = c.humanNotes.length;
    c.humanNotes.push(`Answer to "${c.question ?? 'your question'}": ${text.trim()}`);
    c.thread = [...(c.thread ?? []), { id: newId('m'), at: nowIso(), from: 'you', text: text.trim(), files: files.length ? files : undefined, via: 'answer', stage: c.stageIndex, noteAt }];
    this.decide(c, 'answer', text);
    c.retries = 0;
    this.requeue(c, 'you answered; the bee continues');
  }

  /** Dollars left before the task's or the day's usage limit (null: no limit). */
  usageRoom(cell: Cell): number | null {
    const cfg = this.store.getConfig();
    const rooms: number[] = [];
    const limit = cfg.maxCostPerTaskUsd;
    const cap = cell.costCap ?? limit;
    if (limit && cap) rooms.push(cap - cell.costUsd);
    if (cfg.maxCostPerDayUsd !== null && cfg.maxCostPerDayUsd !== undefined) rooms.push(cfg.maxCostPerDayUsd - this.costToday());
    return rooms.length ? Math.max(0.05, Math.min(...rooms)) : null;
  }

  /** A bee was stopped in the middle of its step because the usage limit was reached. */
  private stoppedAtLimit(cell: Cell, bee: Bee): void {
    const cfg = this.store.getConfig();
    const day = cfg.maxCostPerDayUsd !== null && cfg.maxCostPerDayUsd !== undefined && this.costToday() >= cfg.maxCostPerDayUsd - 0.01;
    cell.interrupted = 'closed';
    if (day)
      return this.escalate(
        cell,
        `The ${beeLabel(bee)} was stopped in the middle of its step: today's Claude usage reached your daily limit of $${cfg.maxCostPerDayUsd!.toFixed(2)}. It keeps its conversation. Raise the daily limit in Settings and click Retry, or carry on tomorrow.`,
        { why: `Daily usage limit reached ($${this.costToday().toFixed(2)} of $${cfg.maxCostPerDayUsd!.toFixed(2)})`, action: 'retry' }
      );
    const cap = cell.costCap ?? cfg.maxCostPerTaskUsd ?? 0;
    return this.escalate(
      cell,
      `The ${beeLabel(bee)} was stopped in the middle of its step: this task reached your usage limit of $${cap.toFixed(2)} (it has used about $${cell.costUsd.toFixed(2)}). It keeps its conversation and carries on where it stopped if you allow more. A task that asks to analyse a whole project reads thousands of files: narrowing it to one module costs far less.`,
      { why: `Usage limit reached ($${cell.costUsd.toFixed(2)} of $${cap.toFixed(2)})`, action: 'allowMore' }
    );
  }

  /** The task reached its usage limit: allow one more limit's worth, then carry on. */
  allowMoreCost(id: string): void {
    const c = this.mustGet(id);
    const limit = this.store.getConfig().maxCostPerTaskUsd ?? 0;
    c.costCap = c.costUsd + Math.max(limit, 0.5);
    this.decide(c, 'hint', `Allowed $${Math.max(limit, 0.5).toFixed(2)} more usage.`);
    c.retries = 0;
    this.requeue(c, `you allowed more usage (up to $${c.costCap.toFixed(2)})`);
  }

  setLimits(id: string, limits: string[]): void {
    const c = this.mustGet(id);
    c.limits = limits.map((l) => l.trim()).filter(Boolean);
    this.save(c);
    this.event(c, 'limits for this task updated');
  }

  requestChanges(id: string, text: string): void {
    const c = this.mustGet(id);
    c.humanNotes.push(`Changes requested: ${text.trim()}`);
    this.decide(c, 'changes', text);
    if (c.status === 'approval' && (c.approvalKind === 'rootcause' || c.approvalKind === 'quickfix')) {
      // "Investigate further": part of the conversation with the Investigator.
      c.thread = [...(c.thread ?? []), { id: newId('m'), at: nowIso(), from: 'you', text: text.trim() }];
    }
    if (c.status === 'honey') {
      const line = this.pipelineFor(c);
      const coder = line.findIndex((b) => b.tools.includes('edit'));
      if (coder >= 0 && text.trim().length > 12) c.ruleOffer = { text: text.trim(), beeId: line[coder].from ?? line[coder].id, beeName: line[coder].step ? 'Coder' : line[coder].name };
      c.stageIndex = coder >= 0 ? coder : 0;
      c.pushApproved = false;
      c.reviewRounds = 0;
      c.finishedAt = undefined;
    }
    c.retries = 0;
    this.requeue(c, 'you asked for changes');
  }

  retry(id: string, hint: string): void {
    const c = this.mustGet(id);
    if (hint.trim()) {
      c.humanNotes.push(`Hint: ${hint.trim()}`);
      this.decide(c, 'hint', hint);
    }
    c.retries = 0;
    c.reviewRounds = 0;
    this.requeue(c, 'retrying with your hint');
  }

  // ---------------- 0.10: remove, delete, later ----------------

  /** Postponed tasks coming back, and deletions whose undo time is over. Runs even when the hive is paused. */
  housekeeping(now = Date.now()): void {
    for (const c of this.store.cells()) {
      if (c.later?.until && Date.parse(c.later.until) <= now) this.bringBack(c.id, 'its time came');
      if (c.deleteAt && Date.parse(c.deleteAt) <= now) void this.finishDelete(c.id);
    }
  }

  /**
   * Remove a task from the hive at any stage. A working bee is stopped first (its conversation is
   * kept). The task goes to History under Removed and can be restored where it was. A finished task
   * is only taken off the Hive page.
   */
  async remove(id: string): Promise<void> {
    const c = this.mustGet(id);
    if (this.held.has(id) || c.syncing) throw new Error('Get latest is still running for this task. Try again in a moment.');
    if (['merged', 'handed'].includes(c.status)) {
      c.hidden = true;
      this.save(c);
      this.event(c, 'taken off the hive (still in History)');
      return;
    }
    if (c.status === 'cancelled') return;
    const was = c.status === 'running' ? 'queued' : c.status;
    c.removedFrom = { status: was, approvalKind: c.approvalKind, note: c.note, question: c.question, at: nowIso() };
    this.save(c);
    await this.stopNow(id).catch(() => undefined);
    const fresh = this.mustGet(id);
    fresh.status = 'cancelled';
    fresh.activity = undefined;
    fresh.later = undefined;
    fresh.laterAfterStep = undefined;
    fresh.finishedAt = nowIso();
    this.save(fresh);
    this.event(fresh, 'removed from the hive (Restore puts it back)');
  }

  /** Put a removed or hidden task back where it was. */
  restore(id: string): void {
    const c = this.mustGet(id);
    if (c.hidden) {
      c.hidden = undefined;
      c.deleteAt = undefined;
      this.save(c);
      this.event(c, 'back on the hive');
      return;
    }
    if (c.status !== 'cancelled') {
      c.deleteAt = undefined;
      c.deleteBranch = undefined;
      this.save(c);
      return;
    }
    const was = c.removedFrom;
    c.removedFrom = undefined;
    c.deleteAt = undefined;
    c.deleteBranch = undefined;
    c.finishedAt = undefined;
    if (!was) {
      // Removed before 0.10 (nothing kept of where it was): it continues from its step.
      this.requeue(c, 'restored to the hive: it continues from its step');
      return;
    }
    c.status = was.status;
    c.approvalKind = was.approvalKind;
    c.note = was.note;
    c.question = was.question;
    this.save(c);
    this.event(c, 'restored to the hive');
    if (c.status === 'queued') setTimeout(() => void this.tick(), 200);
  }

  /** Delete for good, after a few seconds in which Undo puts it back. A working bee is stopped first. */
  async deleteTask(id: string, alsoBranch = false, undoMs = 10_000): Promise<void> {
    const c = this.mustGet(id);
    if (!c.removedFrom && !['merged', 'handed', 'cancelled'].includes(c.status)) await this.remove(id);
    const fresh = this.mustGet(id);
    fresh.deleteAt = new Date(Date.now() + undoMs).toISOString();
    fresh.deleteBranch = alsoBranch || undefined;
    this.save(fresh);
    setTimeout(() => this.housekeeping(), undoMs + 50);
  }

  undoDelete(id: string): void {
    const c = this.store.cell(id);
    if (!c?.deleteAt) return;
    c.deleteAt = undefined;
    c.deleteBranch = undefined;
    // Undo puts it back as it was before Delete: removed tasks stay in History, others go back to the hive.
    this.save(c);
    if (c.removedFrom) this.restore(id);
  }

  private async finishDelete(id: string): Promise<void> {
    const c = this.store.cell(id);
    if (!c?.deleteAt) return;
    c.deleteAt = undefined;
    this.store.saveCell(c);
    const project = this.store.projects().find((p) => p.id === c.projectId);
    await this.closeSnapshot(c).catch(() => undefined);
    await this.cleanup(c).catch(() => undefined);
    if (c.deleteBranch && c.branch && project && this.modeOf(c, project) === 'separate') {
      // Only AutoHive's own branch, never one you made.
      if (c.branch.startsWith('autohive/')) await this.d.git.deleteBranch?.(project.repoPath, c.branch).catch(() => undefined);
    }
    const runs = this.store.runs(id);
    for (const r of runs) for (const f of [r.logFile, r.outputFile]) if (f) fs.rmSync(f, { force: true });
    fs.rmSync(this.cellDir(c), { recursive: true, force: true });
    this.store.deleteCell(id);
    this.event(null, `Deleted ${c.workItemId ? '#' + c.workItemId : `"${c.title}"`} for good.`);
    this.changed();
  }

  /**
   * Postpone a task: until a time, or until you bring it back. A working bee is stopped (its
   * conversation is kept, no try used), or, with finishStep, finishes its step first.
   */
  async postpone(id: string, until: string | null, note: string, finishStep = false): Promise<void> {
    const c = this.mustGet(id);
    if (['merged', 'handed', 'cancelled'].includes(c.status)) throw new Error('This task is finished.');
    if (until && Number.isNaN(Date.parse(until))) throw new Error('That time could not be read.');
    if (until && Date.parse(until) <= Date.now()) throw new Error('Choose a time in the future.');
    const later = { until: until ?? undefined, note: note.trim() || undefined, at: nowIso() };
    const when = until ? `until ${new Date(until).toLocaleString()}` : 'until you bring it back';
    if (this.active.has(id) && finishStep) {
      c.laterAfterStep = later;
      this.save(c);
      this.event(c, `will be postponed ${when} when the bee finishes its step`);
      return;
    }
    c.later = later;
    c.laterAfterStep = undefined;
    this.save(c);
    await this.stopNow(id).catch(() => undefined);
    this.event(this.mustGet(id), `postponed ${when}${later.note ? `: ${later.note}` : ''}`);
  }

  /** Stop: the bee stops, and the task waits for you with Continue (a hint) or take it from here. */
  async stopTask(id: string): Promise<void> {
    const c = this.mustGet(id);
    if (!['running', 'queued'].includes(c.status)) throw new Error('No bee is working on this task.');
    if (!this.active.has(id)) return this.stoppedByYou(c);
    c.stopAsked = true;
    this.save(c);
    await this.stopNow(id);
  }

  private stoppedByYou(c: Cell): void {
    c.status = 'escalated';
    c.activity = undefined;
    c.chat = undefined;
    c.interrupted = 'closed';
    c.stop = { why: 'You stopped the bee. It keeps its conversation: continue (with a hint if you like), or take it from here.' };
    c.note = 'You stopped the bee.';
    this.save(c);
    this.event(c, 'stopped by you; it waits for you');
  }

  bringBack(id: string, why = 'you brought it back'): void {
    const c = this.store.cell(id);
    if (!c || (!c.later && !c.laterAfterStep)) return;
    c.later = undefined;
    c.laterAfterStep = undefined;
    this.save(c);
    this.event(c, `back from later (${why})`);
    if (c.status === 'queued') setTimeout(() => void this.tick(), 200);
  }

  // ---------------- 0.9: give to another bee, edit and resend, redo a step, ask ----------------

  /** Stop the bee working on a task and wait until it has stopped. */
  private async stopNow(id: string): Promise<void> {
    const ac = this.active.get(id);
    if (!ac) return;
    ac.abort();
    const until = Date.now() + 60_000;
    while (this.active.has(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    if (this.active.has(id)) throw new Error('The bee did not stop in time. Try again in a moment.');
  }

  /** The runs that count (not set aside, not questions you asked about the task). */
  private liveRuns(id: string): Run[] {
    return this.store.runs(id).filter((r) => !r.dropped && !r.ask);
  }

  /**
   * Give the task to another bee next. An open task with its work ready carries on (same folder, and
   * in Lead mode the same conversation); a finished one carries on as a follow-up task that keeps the
   * conversation and the earlier answers.
   */
  giveTo(id: string, beeId: string, note: string): string {
    const c = this.mustGet(id);
    const bee = this.store.bees().find((b) => b.id === beeId && b.enabled);
    if (!bee) throw new Error('That bee is switched off or no longer exists.');
    if (this.active.has(id) || c.status === 'running' || c.status === 'queued') throw new Error('A bee is working on this task: give it to another bee when it stops.');
    if (['merged', 'handed', 'cancelled'].includes(c.status)) return this.followUp(c, bee, note);
    if (c.status !== 'honey') throw new Error('Give it to another bee when this step is finished.');
    const line = this.pipelineFor(c).map((b) => b.id);
    c.beeIds = [...line.slice(0, Math.min(c.stageIndex, line.length)), beeId];
    c.stageIndex = c.beeIds.length - 1;
    const label = beeLabel(this.pipelineFor(c)[c.stageIndex] ?? bee);
    const t = note.trim();
    if (t) {
      c.humanNotes.push(`For the ${label}: ${t}`);
      c.thread = [...(c.thread ?? []), { id: newId('m'), at: nowIso(), from: 'you', text: `Next: the ${label}. ${t}` }];
    }
    this.decide(c, 'hint', `Gave it to the ${label}${t ? `: ${t}` : ''}`);
    c.retries = 0;
    c.reviewRounds = 0;
    c.reviewNotes = undefined;
    c.pushApproved = false;
    c.finishedAt = undefined;
    c.endRef = undefined;
    this.requeue(c, `you gave it to the ${label}`);
    return c.id;
  }

  private followUp(old: Cell, bee: Bee, note: string): string {
    const dir = this.cellDir(old);
    const f = this.addCell(old.projectId, old.title, old.description, old.workItemId, old.kind, { beeIds: [bee.id], isBug: old.isBug ?? undefined });
    const fdir = this.cellDir(f);
    // The earlier answers go into the new task's folder (the bees may read only there and the project).
    const earlier: string[] = [];
    for (const file of fs.readdirSync(dir).filter((x) => /^\d\d-.*\.md$|^changes\.diff$/.test(x)).sort()) {
      const to = path.join(fdir, `earlier-${file}`);
      fs.copyFileSync(path.join(dir, file), to);
      earlier.push(to);
    }
    const fresh = this.mustGet(f.id);
    fresh.followOf = old.id;
    // Same conversations: the bee remembers the earlier task (Claude Code carries it on).
    fresh.sessions = old.sessions ? Object.fromEntries(Object.entries(old.sessions).map(([k, v]) => [k, { ...v, thread: 0, notes: 0, open: false }])) : undefined;
    fresh.attachments = old.attachments;
    if (old.attachments?.length) {
      fs.mkdirSync(path.join(fdir, 'attachments'), { recursive: true });
      for (const a of old.attachments)
        for (const x of [a.file, a.textFile, a.errors?.file].filter(Boolean) as string[]) {
          const from = path.join(dir, 'attachments', x);
          if (fs.existsSync(from)) fs.copyFileSync(from, path.join(fdir, 'attachments', x));
        }
    }
    fresh.limits = old.limits;
    const tag = old.workItemId ? `#${old.workItemId}` : `"${old.title}"`;
    fresh.humanNotes.push(
      `This carries on from the earlier task ${tag}, which is finished.${earlier.length ? ` Its answers and changes: ${earlier.join(', ')}.` : ''} The code may have changed since (check it in, Get Latest): look at the files as they are now.`
    );
    if (note.trim()) fresh.humanNotes.push(`For the ${bee.name} bee: ${note.trim()}`);
    this.save(fresh);
    this.event(fresh, `carries on from ${tag}, with the ${bee.name} bee`);
    return fresh.id;
  }

  /** Can this message still be edited? Only in the step it was sent in, while the task is open. */
  private editCheck(c: Cell, messageId: string): { ok: boolean; why?: string; msg?: ThreadMessage; idx: number; after: Run[] } {
    const thread = c.thread ?? [];
    const idx = thread.findIndex((m) => m.id === messageId);
    const msg = thread[idx];
    const no = (why: string) => ({ ok: false, why, idx, after: [] as Run[] });
    if (['merged', 'handed', 'cancelled'].includes(c.status)) return no('This task is finished.');
    if (!msg || msg.from !== 'you') return no('That message cannot be edited.');
    if (!msg.via) return no('Only messages you wrote in the chat can be edited (not decisions or older messages).');
    const after = this.liveRuns(c.id).filter((r) => r.startedAt >= msg.at);
    if (new Set(after.map((r) => r.beeId)).size > 1 || (msg.stage !== undefined && c.stageIndex > msg.stage + 1))
      return no('The task has moved on to another step since. Use Redo on that step instead.');
    if (msg.stage !== undefined && c.stageIndex > msg.stage && after.some((r) => r.stage !== undefined && r.stage > msg.stage!)) return no('The task has moved on to another step since. Use Redo on that step instead.');
    return { ok: true, msg, idx, after };
  }

  async editImpact(id: string, messageId: string): Promise<{ replies: number; files: number; running: boolean; ok: boolean; why?: string }> {
    const c = this.mustGet(id);
    const k = this.editCheck(c, messageId);
    if (!k.ok) return { replies: 0, files: 0, running: false, ok: false, why: k.why };
    const replies = (c.thread ?? []).slice(k.idx + 1).filter((m) => m.from === 'bee').length;
    const files = k.after[0] ? (await this.filesSince(c, k.after[0]).catch(() => [])).length : 0;
    return { replies, files, running: this.active.has(id), ok: true };
  }

  /**
   * Edit a message you sent and send it again, like Claude: the bee's replies after it go, files
   * those replies changed are put back, and the bee carries on from its conversation as it was
   * before the message (or, if that copy is gone, is told the old message no longer counts).
   */
  async editMessage(id: string, messageId: string, text: string): Promise<void> {
    const t = text.trim();
    if (!t) throw new Error('Write the message first.');
    if (!this.editCheck(this.mustGet(id), messageId).ok) throw new Error(this.editCheck(this.mustGet(id), messageId).why);
    await this.stopNow(id);
    const c = this.mustGet(id);
    const k = this.editCheck(c, messageId);
    if (!k.ok || !k.msg) throw new Error(k.why);
    const msg = k.msg;
    const old = msg.text;
    if (old === t) throw new Error('The message is the same as before.');
    const project = this.store.projects().find((p) => p.id === c.projectId);
    const first = k.after[0];
    let undone = 0;
    if (first && project) undone = await this.undoSince(c, project, first);
    const fresh = this.mustGet(id);
    // The conversation as it was before this message.
    const restored = first ? this.rewind(fresh, first) : true;
    // The message itself, and what the bees are given.
    const m = (fresh.thread ?? [])[k.idx];
    m.earlier = [...(m.earlier ?? []), { text: old, at: m.at }];
    m.text = t;
    m.at = nowIso();
    fresh.thread = (fresh.thread ?? []).slice(0, k.idx + 1);
    if (m.noteAt !== undefined && fresh.humanNotes[m.noteAt] !== undefined) {
      const n = fresh.humanNotes[m.noteAt];
      fresh.humanNotes[m.noteAt] = n.includes(old) ? n.split(old).join(t) : `Message: ${t}`;
    }
    if (!restored) fresh.humanNotes.push(`The developer changed an earlier message. Ignore what they wrote before ("${old.slice(0, 300)}") and your answer to it. What they mean: ${t}`);
    for (const r of k.after) this.store.saveRun({ ...r, dropped: true });
    this.restoreStageFile(fresh, msg.stage ?? fresh.stageIndex);
    fresh.pendingAccess = (fresh.pendingAccess ?? []).filter((a) => a.at < msg.at);
    if (!fresh.pendingAccess.length) fresh.pendingAccess = undefined;
    fresh.decisions = (fresh.decisions ?? []).filter((d) => !d.runId || !k.after.some((r) => r.id === d.runId));
    if (msg.stage !== undefined) fresh.stageIndex = msg.stage;
    fresh.retries = 0;
    fresh.chat = m.via === 'chat' && m.wait ? { ...m.wait } : undefined;
    this.requeue(fresh, `you edited your message${undone ? ` (${undone} file change${undone === 1 ? '' : 's'} undone)` : ''}; the bee answers again`);
  }

  /** "Use this version": an earlier answer of the step becomes its answer again (a copy, so both stay readable). */
  useVersion(id: string, runId: string): void {
    const c = this.mustGet(id);
    if (!['approval', 'question', 'escalated', 'honey'].includes(c.status) || this.isActive(id)) throw new Error('You can go back to an earlier version while the task waits for you.');
    const old = this.store.runs(id).find((r) => r.id === runId);
    if (!old?.outputFile || !fs.existsSync(old.outputFile) || old.chat || old.dropped || old.ask) throw new Error('That version is no longer there.');
    const line = this.pipelineFor(c);
    const stage = old.stage ?? c.stageIndex;
    const bee = line[stage];
    if (!bee || bee.id !== old.beeId || stage !== c.stageIndex) throw new Error('That version belongs to another step.');
    const run: Run = {
      id: newId('r'),
      cellId: id,
      beeId: old.beeId,
      beeName: old.beeName,
      startedAt: nowIso(),
      endedAt: nowIso(),
      outcome: old.outcome,
      summary: old.summary,
      costUsd: 0,
      logFile: old.logFile,
      outputFile: path.join(path.dirname(old.outputFile), `run-${Date.now().toString(36)}-copy.md`),
      stage,
      sessionKey: old.sessionKey,
      restoredFrom: old.id
    };
    fs.copyFileSync(old.outputFile, run.outputFile!);
    fs.copyFileSync(old.outputFile, path.join(this.cellDir(c), `${String(stage + 1).padStart(2, '0')}-${bee.id}.md`));
    this.store.saveRun(run);
    const at = new Date(old.endedAt ?? old.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    c.humanNotes.push(`The developer went back to the earlier version of the ${beeLabel(bee)}'s answer (from ${at}). That version is the one to follow, not the later one from the chat.`);
    this.event(c, `you went back to the ${beeLabel(bee)}'s answer from ${at}`);
    this.save(c);
  }

  /** Put a step's saved answer back to its latest kept run (after runs were set aside). */
  private restoreStageFile(c: Cell, stage: number): void {
    const line = this.pipelineFor(c);
    const bee = line[stage];
    if (!bee) return;
    const file = path.join(this.cellDir(c), `${String(stage + 1).padStart(2, '0')}-${bee.id}.md`);
    const keep = this.liveRuns(c.id).filter((r) => !r.chat && r.beeId === bee.id && (r.stage === undefined || r.stage === stage) && r.outputFile && fs.existsSync(r.outputFile)).at(-1);
    if (keep) fs.copyFileSync(keep.outputFile!, file);
    else fs.rmSync(file, { force: true });
  }

  /** Files the bees changed since a run started (only theirs, never yours). */
  private async filesSince(c: Cell, first: Run): Promise<string[]> {
    const project = this.store.projects().find((p) => p.id === c.projectId);
    if (!project) return [];
    const direct = this.modeOf(c, project) === 'direct';
    const base = first.beforeRef ?? (direct ? c.baseRef : undefined);
    if (!base) return [];
    const t = await this.tracker(c, project);
    const changed = (await t.list(base)).map((f) => f.path);
    if (!direct) return changed;
    const mine = new Set((c.beeFiles ?? []).map((f) => f.replace(/\\/g, '/').toLowerCase()));
    return changed.filter((f) => mine.has(f.replace(/\\/g, '/').toLowerCase()));
  }

  /** Put back the files the bees changed since a run started. Returns how many. */
  private async undoSince(c: Cell, project: Project, first: Run): Promise<number> {
    const direct = this.modeOf(c, project) === 'direct';
    if (direct && c.baseRef) await this.settleFolder(c, project, new Set(), 'before undoing the bees\' changes').catch(() => undefined);
    const fresh = this.mustGet(c.id);
    const base = first.beforeRef ?? (direct ? fresh.baseRef : undefined);
    const files = await this.filesSince(fresh, first);
    if (!base || !files.length) return 0;
    const t = await this.tracker(fresh, project);
    await t.undo(base, files);
    if (direct) {
      fresh.lastRef = await t.snapshot('After AutoHive put back the bees\' changes');
      const still = new Set((await t.list(fresh.baseRef!)).map((f) => f.path.replace(/\\/g, '/').toLowerCase()));
      fresh.beeFiles = (fresh.beeFiles ?? []).filter((f) => still.has(f.replace(/\\/g, '/').toLowerCase()));
    } else {
      await this.d.git.commitAll(fresh.worktree, `AutoHive: put back ${files.length} file${files.length === 1 ? '' : 's'} (edited message or redone step)`).catch(() => false);
    }
    this.save(fresh);
    this.event(fresh, `put back ${files.length} file${files.length === 1 ? '' : 's'} the bees changed: ${files.slice(0, 5).join(', ')}${files.length > 5 ? '…' : ''}`);
    return files.length;
  }

  /**
   * Take a conversation back to just before a run: from the copy made then (a new conversation id),
   * or, when the run started it, by starting fresh. False when neither is possible.
   */
  private rewind(c: Cell, first: Run): boolean {
    const key = first.sessionKey;
    if (!key || !c.sessions?.[key]) return true;
    if (!first.sessionSince) {
      // That run started the conversation: the next one starts it again, with everything it needs.
      const { [key]: _gone, ...rest } = c.sessions;
      c.sessions = rest;
      return true;
    }
    if (first.sessionCopy) {
      const newId = randomUUID();
      if (restoreSession(first.sessionCopy, c.sessions[key].id, newId)) {
        c.sessions = { ...c.sessions, [key]: { ...first.sessionSince, id: newId } };
        return true;
      }
    }
    return false;
  }

  /** The step a bee id stands for in a task (its latest place in the line, up to where the task is). */
  private stepIndex(c: Cell, beeId: string): number {
    const line = this.pipelineFor(c);
    let k = -1;
    line.forEach((b, i) => {
      if (b.id === beeId && i <= c.stageIndex) k = i;
    });
    return k;
  }

  async redoImpact(id: string, beeId: string): Promise<{ steps: string[]; files: number; ok: boolean; why?: string }> {
    const c = this.mustGet(id);
    if (['merged', 'handed', 'cancelled'].includes(c.status)) return { steps: [], files: 0, ok: false, why: 'This task is finished. Use Give to another bee to carry on.' };
    const k = this.stepIndex(c, beeId);
    const line = this.pipelineFor(c);
    const runs = this.liveRuns(id);
    const first = runs.find((r) => (r.stage ?? line.findIndex((b) => b.id === r.beeId)) === k);
    if (k < 0 || !first) return { steps: [], files: 0, ok: false, why: 'That step has not run yet.' };
    const later = runs.filter((r) => r.startedAt >= first.startedAt);
    const steps = [...new Set(later.map((r) => line[r.stage ?? -1] ?? line.find((b) => b.id === r.beeId)).filter(Boolean).map((b) => (b!.step ? b!.step : `${b!.name} bee`)))];
    return { steps, files: (await this.filesSince(c, first).catch(() => [])).length, ok: true };
  }

  /**
   * Run a step again with your note. Its answer and the later steps are set aside (still readable),
   * files they changed are put back, and the conversation goes back to before the step.
   */
  async redoStep(id: string, beeId: string, note: string): Promise<void> {
    const pre = await this.redoImpact(id, beeId);
    if (!pre.ok) throw new Error(pre.why);
    await this.stopNow(id);
    let c = this.mustGet(id);
    const project = this.store.projects().find((p) => p.id === c.projectId);
    if (!project) throw new Error('Its project was removed from AutoHive.');
    const line = this.pipelineFor(c);
    const k = this.stepIndex(c, beeId);
    const runs = this.liveRuns(id);
    const first = runs.find((r) => (r.stage ?? line.findIndex((b) => b.id === r.beeId)) === k)!;
    const later = runs.filter((r) => r.startedAt >= first.startedAt);
    await this.undoSince(c, project, first);
    c = this.mustGet(id);
    const restored = this.rewind(c, first);
    // Bees after this step that had their own conversations start them again.
    for (const key of new Set(later.map((r) => r.sessionKey).filter((x) => x && x !== first.sessionKey) as string[])) {
      const before = runs.some((r) => r.sessionKey === key && r.startedAt < first.startedAt);
      if (!before && c.sessions?.[key]) {
        const { [key]: _gone, ...rest } = c.sessions;
        c.sessions = rest;
      }
    }
    for (const r of later) this.store.saveRun({ ...r, dropped: true });
    const dir = this.cellDir(c);
    for (const f of fs.readdirSync(dir)) {
      const n = /^(\d\d)-.*\.md$/.exec(f);
      if (n && Number(n[1]) - 1 >= k) fs.rmSync(path.join(dir, f), { force: true });
    }
    if (first.threadAt !== undefined) c.thread = (c.thread ?? []).slice(0, first.threadAt);
    if (first.notesAt !== undefined) c.humanNotes = c.humanNotes.slice(0, first.notesAt);
    c.decisions = (c.decisions ?? []).filter((d) => !d.runId || !later.some((r) => r.id === d.runId));
    const bee = line[k];
    const label = bee.step ? `${bee.step} step` : `${bee.name} bee`;
    const t = note.trim();
    if (t) {
      c.humanNotes.push(`Do the ${label} again. ${t}`);
      c.thread = [...(c.thread ?? []), { id: newId('m'), at: nowIso(), from: 'you', text: `Redo the ${label}: ${t}` }];
      c.ruleOffer = { text: t, beeId: bee.from ?? bee.id, beeName: bee.from ? (this.store.bees().find((b) => b.id === bee.from)?.name ?? bee.step ?? bee.name) : bee.name };
    } else c.humanNotes.push(`Do the ${label} again.`);
    if (!restored) c.humanNotes.push(`Your earlier work on the ${label} and after it no longer counts: start this step again from what you knew before it.`);
    const firstEdit = line.findIndex((b) => b.tools.includes('edit'));
    const inv = line.findIndex((b) => b.id === 'investigator' || b.id === 'lead-investigate');
    if (inv >= 0 && k <= inv) {
      c.fixReady = false;
      if (!c.depth) {
        c.level = undefined;
        c.levelWhy = undefined;
      }
    }
    if (firstEdit < 0 || k <= firstEdit) c.roWarned = false;
    c.stageIndex = k;
    c.retries = 0;
    c.reviewRounds = 0;
    c.reviewNotes = undefined;
    c.pushApproved = false;
    c.finishedAt = undefined;
    c.pendingAccess = undefined;
    c.chat = undefined;
    this.requeue(c, `you asked to redo the ${label}`);
  }

  dismissRuleOffer(id: string): void {
    const c = this.mustGet(id);
    c.ruleOffer = undefined;
    this.save(c);
  }

  private asking = new Set<string>();

  /**
   * Ask about a task or one of its changes. The bee that did the work answers from its own
   * conversation, read-only (it can read the code, never change it). The answer is kept with the task.
   */
  askAbout(id: string, question: string, about?: { file: string; line?: number; hunk?: string }): void {
    const c = this.mustGet(id);
    const q = question.trim();
    if (!q) throw new Error('Write your question first.');
    if (this.asking.has(id)) throw new Error('The bee is still answering your last question about this task.');
    if (this.active.has(id) || c.status === 'running') throw new Error('A bee is working on this task right now. Ask when it stops.');
    const project = this.store.projects().find((p) => p.id === c.projectId);
    if (!project) throw new Error('Its project was removed from AutoHive.');
    const runs = this.liveRuns(id);
    const line = this.pipelineFor(c);
    // The conversation that did the work: the Lead's, else the bee that changed code, else the last one.
    const keyOf = (r: Run) => r.sessionKey ?? r.beeId;
    const edit = [...runs].reverse().find((r) => line.find((b) => b.id === r.beeId)?.tools.includes('edit'));
    const pick = runs.find((r) => keyOf(r) === 'lead') ?? edit ?? runs.at(-1);
    if (!pick) throw new Error('No bee has worked on this task yet.');
    const key = keyOf(pick);
    const bee = line.find((b) => b.id === pick.beeId) ?? this.store.bees().find((b) => b.id === pick.beeId);
    const name = key === 'lead' ? 'Lead bee' : bee ? `${bee.name} bee` : 'bee';
    const entry: AskEntry = { id: newId('q'), at: nowIso(), q, bee: name, about: about ? { file: about.file, line: about.line } : undefined, status: 'asking' };
    c.asks = [...(c.asks ?? []), entry];
    this.save(c);
    this.asking.add(id);
    void this.runAsk(c.id, entry.id, project, key, bee, about).finally(() => {
      this.asking.delete(id);
      this.changed();
    });
  }

  isAsking(id: string): boolean {
    return this.asking.has(id);
  }

  private async runAsk(cellId: string, askId: string, project: Project, key: string, bee: Bee | undefined, about?: { file: string; line?: number; hunk?: string }): Promise<void> {
    const c = this.mustGet(cellId);
    const entry = (c.asks ?? []).find((a) => a.id === askId)!;
    const dir = this.cellDir(c);
    const direct = this.modeOf(c, project) === 'direct';
    const folder = !direct && c.worktree && fs.existsSync(c.worktree) ? c.worktree : project.repoPath;
    const session = c.sessions?.[key];
    const logs = path.join(this.d.dataDir(), 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const run: Run = { id: newId('r'), cellId, beeId: 'ask', beeName: 'Your question', startedAt: nowIso(), costUsd: 0, logFile: path.join(logs, `${cellId}-ask-${askId}.jsonl`), ask: true, chat: true };
    this.store.saveRun(run);
    const saved = fs.readdirSync(dir).filter((f) => /^\d\d-.*\.md$|^changes\.diff$|^earlier-/.test(f)).map((f) => path.join(dir, f));
    const prompt = (fromSaved: boolean) =>
      [
        `# AutoHive: a question about task ${c.workItemId ? `#${c.workItemId} ` : ''}"${c.title}"`,
        fromSaved
          ? `You are the ${entry.bee} in AutoHive. Your earlier conversation about this task is no longer available, so answer from what the bees saved. The task: ${c.title}\n\n${c.description}`
          : `This is the same conversation in which you worked on this task. The developer has a question about it.`,
        '',
        'Answer from what you did and why. You may read the code to check; you cannot change anything or run commands now, and you must not try.',
        ...(fromSaved && saved.length ? ['', '## What the bees saved (read these first)', ...saved.map((f) => `- ${f}`)] : []),
        ...(about
          ? ['', `## The question is about this change in ${about.file}${about.line ? ` around line ${about.line}` : ''}`, ...(about.hunk ? ['```diff', about.hunk.slice(0, 6000), '```'] : [])]
          : []),
        '',
        '## The question',
        entry.q,
        '',
        '## How to answer',
        '- Plain words, short: a few sentences or a short list, like a colleague in a chat.',
        '- If you are not sure, say so; if the code now differs from what you changed, say that.',
        'End with exactly one line: AUTOHIVE_RESULT {"status": "done", "summary": "one plain sentence"}'
      ].join('\n');
    const go = (fromSaved: boolean) =>
      this.d.runner.run({
        claude: this.d.claudePath() || 'claude',
        cwd: folder,
        prompt: prompt(fromSaved),
        model: bee?.model ?? 'sonnet',
        allowedTools: toolRules(['read', 'search', 'gitRead'], project),
        addDirs: [dir],
        timeoutMs: 10 * 60_000,
        logFile: run.logFile,
        signal: new AbortController().signal,
        settings: beeHookSettings({ tfPath: null }),
        session: fromSaved || !session ? undefined : { id: session.id, resume: true },
        onActivity: () => undefined
      });
    let fromSaved = !session;
    let r = await go(fromSaved).catch((e) => ({ text: (e as Error).message, isError: true, costUsd: 0, timedOut: false, stopped: false }) as Awaited<ReturnType<BeeRunner['run']>>);
    if (r.sessionMissing && !fromSaved) {
      fromSaved = true;
      const again = await go(true);
      r = { ...again, costUsd: again.costUsd + r.costUsd };
    }
    const parsed = parseResult(r.text, r.isError, ['done']);
    const fresh = this.mustGet(cellId);
    const e = (fresh.asks ?? []).find((a) => a.id === askId);
    if (e) {
      const ok = parsed.outcome !== 'failed' && !r.timedOut;
      e.status = ok ? 'done' : 'failed';
      e.a = ok ? parsed.body || parsed.summary : `The bee could not answer: ${parsed.summary || 'no answer'}`;
      e.fromSaved = fromSaved || undefined;
      e.costUsd = r.costUsd;
    }
    fresh.costUsd += r.costUsd;
    this.save(fresh);
    this.store.saveRun({ ...run, endedAt: nowIso(), outcome: parsed.outcome, summary: parsed.summary, costUsd: r.costUsd });
    this.event(fresh, `${entry.bee} answered your question`);
  }

  /**
   * Direct mode: record the folder when a task closes, so the task keeps showing only its own
   * changes even after later tasks change the same folder.
   */
  private async closeSnapshot(c: Cell): Promise<void> {
    const p = this.store.projects().find((x) => x.id === c.projectId);
    if (!p || this.modeOf(c, p) !== 'direct' || !c.baseRef || c.endRef) return;
    try {
      if (!this.active.has(c.id)) await this.settleFolder(c, p, new Set(), 'when the task finished');
      const t = await this.tracker(c, p);
      c.endRef = await t.snapshot(`After AutoHive task ${c.workItemId ?? c.id}`);
    } catch {
      /* the comparison falls back to the next task's snapshot */
    }
  }

  async takeOver(id: string): Promise<void> {
    const c = this.mustGet(id);
    this.active.get(id)?.abort();
    await this.closeSnapshot(c);
    c.status = 'handed';
    c.activity = undefined;
    c.finishedAt = nowIso();
    c.note =
      c.workMode === 'direct'
        ? 'You took it over. The changes so far are in your project folder.'
        : c.worktree
          ? `You took it over. The work so far is on branch ${c.branch}, in ${c.worktree}.`
          : 'You took it over.';
    this.save(c);
    this.event(c, 'taken over by you');
  }

  async markMerged(id: string): Promise<void> {
    const c = this.mustGet(id);
    if (this.held.has(id) || c.syncing) throw new Error('Sync is still running for this task. Try again in a moment.');
    if (c.conflicts?.length) {
      throw new Error(
        `${c.conflicts.length} file${c.conflicts.length === 1 ? ' still has a conflict' : 's still have conflicts'} from the sync. Resolve ${c.conflicts.length === 1 ? 'it' : 'them'} in View changes → Conflicts first, so none of the bees' changes are lost.`
      );
    }
    await this.closeSnapshot(c);
    c.status = 'merged';
    c.finishedAt = nowIso();
    this.save(c);
    this.event(c, 'merged');
    await this.cleanup(c);
  }

  async cancel(id: string): Promise<void> {
    const c = this.mustGet(id);
    if (this.held.has(id) || c.syncing) throw new Error('Sync is still running for this task. Try again in a moment.');
    c.status = 'cancelled';
    c.activity = undefined;
    c.conflicts = undefined;
    c.finishedAt = nowIso();
    this.active.get(id)?.abort();
    await this.closeSnapshot(c);
    this.save(c);
    this.event(c, 'removed from the hive');
    await this.cleanup(c);
  }

  private async cleanup(c: Cell): Promise<void> {
    const p = this.store.projects().find((x) => x.id === c.projectId);
    // Only AutoHive's own work folders are ever removed, never the developer's project folder.
    const own = path.resolve(path.join(this.d.dataDir(), 'worktrees')) + path.sep;
    if (p && c.worktree && this.modeOf(c, p) === 'separate' && path.resolve(c.worktree).startsWith(own)) {
      await this.d.git.removeWorktree(p.repoPath, c.worktree).catch(() => undefined);
    }
  }

  /** Stop every bee now. Their cells go back in line at the same step, and the hive pauses. */
  emergencyStop(): void {
    const cfg = this.store.getConfig();
    this.store.setConfig({ ...cfg, paused: true });
    for (const ac of this.active.values()) ac.abort();
    this.event(null, 'Emergency stop: every bee was stopped and the hive is paused.');
    this.changed();
  }

  /** Stop and wait until no bee is running (used before moving the data folder). */
  async stopAndWait(timeoutMs = 60_000): Promise<void> {
    for (const ac of this.active.values()) ac.abort();
    const until = Date.now() + timeoutMs;
    while (this.active.size && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
    if (this.active.size) throw new Error('Some bees did not stop in time.');
  }
}
