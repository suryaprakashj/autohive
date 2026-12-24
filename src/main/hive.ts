import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Attachment, ConfigCompare, ImportChoices, LogScan, SetupPreview, SetupTestItem } from '../shared/types';
import { errorsMarkdown, looksLikeLog, scanLog } from './logscan';
import { bestMatch, compareFlat, compareMarkdown, devConfigsFor, envFromName, flattenConfig, isConfigFile } from './configdiff';
import { applySetup, linkPendingRules, makeSetup, previewSetup, readSetup, upgradeBackup } from './setupfile';
import { copySession, restoreSession } from './sessions';
import type { AboutInfo, AccessRequest, AppSettings, Bee, Cell, ChangeSummary, CleanupOptions, Config, ConflictDetail, ConflictPick, FileDiff, FilePreview, HealthItem, HiveState, Depth, MergePolicy, MoveProgress, NewCellOptions, Project, ProjectNote, Rule, StepDetail, SyncInfo, ToolCheck, WorkItemSummary } from '../shared/types';
import { rulesFor } from '../shared/types';
import { marked } from 'marked';
import { Azure, FetchFn, gitCredentialHeader, isCloud, orgUrl, patHeader, serverUrl } from './azure';
import { beeToMarkdown, defaultBees, investigatorBee, OLD_INVESTIGATOR, parseMockups, parseRequests, sealMockup, withoutBlocks } from './bees';
import { findProjectFolders } from './others';
import { findGit, type GitInfo } from './gitfind';
import { findDevenv, findVsCode, openInEditor } from './editors';
import { Store } from './db';
import { inspectFolder } from './inspect';
import { docxText, kindOf, MAX_ATTACHMENT_BYTES, saveAttachment } from './attachments';
import { findTf, syncProject } from './sync';
import { codeWords, tfAdd, tfCheckout, tfShelve } from './tfvc';
import { explainGitError, gitEnv } from './gitenv';
import { run, setGitCmd } from './util';
import { setGitAuth } from './gitenv';
import { conflictDetail as readConflict, assemble, mergeBack } from './merge';
import { cleanup, storageReport } from './storage';
import { checkTools } from './doctor';
import { resolveClaude } from './claudepath';
import { checkFolder, folderSize, moveDataFolder, WORKTREES } from './folder';
import { Git } from './git';
import { Queen } from './queen';
import { BeeRunner, claudeSmokeTest } from './runner';
import { SettingsStore } from './settings';

export interface Secrets {
  available(): boolean;
  encrypt(text: string): string;
  decrypt(enc: string): string;
}

export interface HiveDeps {
  settings: SettingsStore;
  runner: BeeRunner;
  fetch: FetchFn;
  secrets: Secrets;
  onChange: () => void;
  onMoveProgress: (p: MoveProgress) => void;
  /** Let Electron sign in with the Windows login (NTLM/Kerberos) to this host. */
  allowWindowsAuth?: (host: string) => void;
  /** Get latest for a project (tests pass a pretend one). */
  sync?: (p: Project) => Promise<{ ok: boolean; message: string }>;
  version: string;
  /** Where the app's files are (its date is the build date on the About page). */
  appPath?: string;
  /** Open a file with its usual program (Electron's shell). */
  openPath?: (p: string) => Promise<unknown>;
  /** Show a Windows notification (Test my setup). */
  notify?: (title: string, body: string) => void;
}

/** Everything AutoHive does, without Electron, so it can be tested on its own. */
export class Hive {
  readonly git = new Git();
  private store: Store | null = null;
  private appSettings: AppSettings;
  readonly queen: Queen;
  private authCache: { key: string; header: string } | null = null;

  constructor(private d: HiveDeps) {
    this.appSettings = d.settings.load();
    this.queen = new Queen({
      store: () => this.requireStore(),
      dataDir: () => this.requireDir(),
      runner: d.runner,
      git: this.git,
      azure: (project) => this.azureClient(undefined, project.azureCollection || undefined),
      claudePath: () => this.claudePath(),
      sync: (p) => this.runSync(p),
      tf: () => this.tf(),
      related: (cell) => this.relatedLines(cell),
      preflight: (p) => this.preflight(p),
      gitOk: () => this.gitInfo.ok,
      onChange: d.onChange
    });
    setGitAuth(() => {
      const cfg = this.store?.getConfig();
      if (!cfg?.azureOrg) return null;
      let pat: string | null = null;
      if (cfg.azureAuth === 'pat' && cfg.azurePatEnc) {
        try {
          pat = this.d.secrets.decrypt(cfg.azurePatEnc);
        } catch {
          pat = null;
        }
      }
      return { server: serverUrl(cfg.azureOrg), auth: cfg.azureAuth, pat };
    });
  }

  private runSync(p: Project) {
    return this.d.sync ? this.d.sync(p) : syncProject(p, this.tf());
  }

  private tfPath: string | null | undefined;
  private tf(): string | null {
    if (this.tfPath === undefined) this.tfPath = findTf();
    return this.tfPath;
  }

  /** The Git AutoHive uses (found at start, and again when you change it or click Check again). */
  gitInfo: GitInfo = { ok: true, path: 'git', version: '' };
  async checkGit(): Promise<GitInfo> {
    this.gitInfo = await findGit(this.store?.getConfig().gitPath ?? '');
    setGitCmd(this.gitInfo.ok ? this.gitInfo.path : 'git');
    if (this.gitInfo.ok && this.store) void this.queen.tick();
    this.d.onChange();
    return this.gitInfo;
  }

  claudePath(): string {
    return resolveClaude(this.store?.getConfig().claudePath ?? '');
  }

  private requireStore(): Store {
    if (!this.store) throw new Error('AutoHive has no data folder yet. Finish the setup first.');
    return this.store;
  }
  private requireDir(): string {
    if (!this.appSettings.dataDir) throw new Error('AutoHive has no data folder yet.');
    return this.appSettings.dataDir;
  }

  /** Open the data folder (if one is set) and start the loop. */
  async init(): Promise<void> {
    await this.checkGit();
    if (!this.appSettings.dataDir) return;
    if (!fs.existsSync(this.appSettings.dataDir)) return; // folder gone: the screens offer setup again
    await this.openStore(this.appSettings.dataDir);
    // A quick Health check at start, so a problem shows as a red dot on Settings.
    setTimeout(() => void this.healthCheck(false).catch(() => undefined), 3000);
  }

  private async openStore(dir: string): Promise<void> {
    this.store = await Store.open(dir);
    if (this.store.bees().length === 0) for (const b of defaultBees()) this.store.saveBee(b);
    {
      // New default bees are added once to an existing hive (a bee you delete stays deleted).
      const cfg = this.store.getConfig();
      const seen = new Set(cfg.seenBees ?? []);
      const have = new Set(this.store.bees().map((b) => b.id));
      for (const b of [investigatorBee()]) {
        if (!seen.has(b.id) && !have.has(b.id)) {
          const triage = this.store.bees().find((x) => x.id === 'triage');
          this.store.saveBee({ ...b, order: triage ? triage.order + 0.5 : b.order });
        }
        seen.add(b.id);
      }
      for (const b of defaultBees()) seen.add(b.id);
      this.store.setConfig({ ...cfg, seenBees: [...seen] });
      // The Investigator of 0.5/0.6 always ran the full investigation: bring an unchanged copy up to date (quick look first).
      const inv = this.store.bees().find((b) => b.id === 'investigator');
      if (inv && OLD_INVESTIGATOR.test(inv.instructions)) {
        const fresh = investigatorBee();
        this.store.saveBee({ ...inv, instructions: fresh.instructions, role: fresh.role });
      }
    }
    {
      // A new version opening this data folder: back up the setup first (the last 3 are kept).
      const cfg = this.store.getConfig();
      const before = cfg.lastVersion ?? (this.store.projects().length || this.store.cells().length ? 'earlier' : null);
      if (before && before !== this.d.version) {
        try {
          upgradeBackup(dir, makeSetup(cfg, this.store.bees(), this.store.projects(), this.d.version), before);
        } catch {
          /* a backup is a help, never a reason not to start */
        }
      }
      if (cfg.lastVersion !== this.d.version) this.store.setConfig({ ...this.store.getConfig(), lastVersion: this.d.version });
    }
    for (const c of this.store.cells().filter((x) => x.syncing && x.baseRef)) {
      // AutoHive closed in the middle of Get latest: the bees' changes are safe in a snapshot. Put them back.
      const p = this.store.projects().find((x) => x.id === c.projectId);
      if (p) await this.finishGetLatest(c.id, p, { ok: false, message: 'Sync was interrupted when AutoHive closed.' }, 'ask').catch(() => undefined);
    }
    this.queen.start();
    this.d.onChange();
  }

  shutdown(): void {
    this.queen.stopTimer();
    this.store?.close();
  }

  // ---------------- state ----------------

  getState(): HiveState {
    const s = this.store;
    const needsSetup = !s;
    const cells = s ? s.cells() : [];
    return {
      settings: this.appSettings,
      needsSetup,
      dataDirSize: s ? folderSize(s.dir) : 0,
      config: s ? { ...s.getConfig(), azurePatEnc: s.getConfig().azurePatEnc ? 'saved' : '' } : ({} as Config),
      projects: s ? s.projects() : [],
      bees: s ? s.bees() : [],
      cells,
      runs: s ? s.runs() : [],
      events: s ? s.events(150) : [],
      stats: {
        startedToday: cells.filter((c) => c.startedAt && new Date(c.startedAt).toDateString() === new Date().toDateString()).length,
        costToday: s ? this.queen.costToday() : 0,
        running: this.queen.runningCount
      },
      version: this.d.version,
      git: this.gitInfo,
      healthProblems: this.lastHealth.filter((h) => h.ok === false).length + (this.gitInfo.ok || this.lastHealth.some((h) => h.key === 'git') ? 0 : 1)
    };
  }

  // ---------------- data folder ----------------

  async setupDataFolder(dir: string, rememberIn: AppSettings['rememberIn']): Promise<void> {
    const chk = await checkFolder(dir, false);
    const usable = chk.hasHive ? await checkFolder(dir, true) : chk;
    if (!chk.hasHive && chk.problems.length) throw new Error(chk.problems.join(' '));
    if (chk.hasHive && usable.problems.length) throw new Error(usable.problems.join(' '));
    fs.mkdirSync(dir, { recursive: true });
    this.queen.stopTimer();
    this.store?.close();
    this.appSettings = { dataDir: dir, rememberIn };
    this.d.settings.save(this.appSettings);
    await this.openStore(dir);
  }

  setRememberIn(where: AppSettings['rememberIn']): void {
    this.appSettings = { ...this.appSettings, rememberIn: where };
    this.d.settings.save(this.appSettings);
    this.d.onChange();
  }

  async moveDataFolder(to: string, mode: 'move' | 'use' | 'fresh', keepOld: boolean): Promise<void> {
    const from = this.requireDir();
    const wasPaused = this.requireStore().getConfig().paused;
    const pause = async () => {
      const s = this.requireStore();
      s.setConfig({ ...s.getConfig(), paused: true });
      this.queen.stopTimer();
      await this.queen.stopAndWait();
    };
    const switchTo = async (dir: string) => {
      this.appSettings = { ...this.appSettings, dataDir: dir };
      this.d.settings.save(this.appSettings);
      this.store = await Store.open(dir);
      if (mode === 'fresh' && this.store.bees().length === 0) for (const b of defaultBees()) this.store.saveBee(b);
      if (mode === 'move') {
        // Cells remember their work folder by full path: point them at the new place.
        for (const c of this.store.cells()) {
          if (c.worktree && c.worktree.toLowerCase().startsWith(from.toLowerCase())) {
            c.worktree = path.join(dir, path.relative(from, c.worktree));
            this.store.saveCell(c);
          }
        }
      }
    };
    const resume = async () => {
      const s = this.requireStore();
      s.setConfig({ ...s.getConfig(), paused: wasPaused });
      this.queen.start();
      this.d.onChange();
    };

    if (mode === 'move') {
      const worktrees = this.requireStore()
        .cells()
        .filter((c) => c.worktree && fs.existsSync(c.worktree) && c.worktree.startsWith(path.join(from, WORKTREES)))
        .map((c) => ({ repo: this.requireStore().projects().find((p) => p.id === c.projectId)?.repoPath ?? '', path: c.worktree }))
        .filter((w) => w.repo);
      await moveDataFolder(from, to, keepOld, worktrees, {
        pause,
        closeDb: () => this.store?.close(),
        moveWorktree: (repo, a, b) => this.git.moveWorktree(repo, a, b),
        switchTo,
        reopenOld: async () => {
          this.appSettings = { ...this.appSettings, dataDir: from };
          this.d.settings.save(this.appSettings);
          this.store = await Store.open(from);
        },
        resume,
        progress: this.d.onMoveProgress
      });
      return;
    }

    const chk = await checkFolder(to, mode === 'use');
    if (chk.problems.length) throw new Error(chk.problems.join(' '));
    this.d.onMoveProgress({ step: 'pause', done: 0, total: 1, message: 'Pausing the hive' });
    await pause();
    this.store?.close();
    fs.mkdirSync(to, { recursive: true });
    await switchTo(to);
    await resume();
    this.d.onMoveProgress({ step: 'done', done: 1, total: 1, message: mode === 'use' ? 'Switched to the data in that folder.' : 'Started fresh in the new folder.' });
  }

  // ---------------- tools and connections ----------------

  async checkTools(names?: string[]): Promise<ToolCheck[]> {
    const needs = new Set(names ?? ['claude', 'git']);
    if (!names) for (const p of this.store?.projects() ?? []) p.profile.needs.forEach((n) => needs.add(n));
    return checkTools([...needs], this.claudePath());
  }

  testClaude() {
    return claudeSmokeTest(this.claudePath());
  }

  private authHeader(cfg: Config, address: string): () => Promise<string> {
    return async () => {
      // Git logins are stored per server, so one header serves every collection on it.
      const key = `${cfg.azureAuth}|${new URL(address).host}|${cfg.azurePatEnc}`;
      if (this.authCache?.key === key) return this.authCache.header;
      const header =
        cfg.azureAuth === 'pat' ? patHeader(this.d.secrets.decrypt(cfg.azurePatEnc)) : cfg.azureAuth === 'windows' ? '' : await gitCredentialHeader(address);
      this.authCache = { key, header };
      return header;
    };
  }

  /** A client for one address: a collection, the server itself, or a cloud organisation. */
  azureClient(cfgOverride?: Config, address?: string): Azure | null {
    const cfg = cfgOverride ?? this.store?.getConfig();
    if (!cfg || !cfg.azureOrg) return null;
    if (cfg.azureAuth === 'pat' && !cfg.azurePatEnc) return null;
    const addr = address || cfg.azureOrg;
    if (cfg.azureAuth === 'windows') {
      try {
        this.d.allowWindowsAuth?.(new URL(orgUrl(addr)).host);
      } catch {
        /* bad address: the call below reports it */
      }
    }
    return new Azure(addr, this.authHeader(cfg, orgUrl(addr)), this.d.fetch);
  }

  /** Connect once: to the cloud organisation, or to the company server with all its collections. */
  async azureConnect(org: string, auth: Config['azureAuth'], pat?: string): Promise<{ ok: boolean; message: string; collections: string[] }> {
    const s = this.requireStore();
    const cur = s.getConfig();
    const patEnc = auth === 'pat' ? (pat ? this.d.secrets.encrypt(pat) : cur.azurePatEnc) : cur.azurePatEnc;
    if (auth === 'pat' && !patEnc) return { ok: false, message: 'Paste your personal access token.', collections: [] };
    let address: string;
    try {
      address = serverUrl(org);
    } catch (e) {
      return { ok: false, message: (e as Error).message, collections: [] };
    }
    const trial: Config = { ...cur, azureOrg: address, azureAuth: auth, azurePatEnc: patEnc };
    this.authCache = null;
    try {
      let collections: string[];
      if (isCloud(address)) {
        const n = (await this.azureClient(trial)!.projects()).length;
        collections = [address];
        s.setConfig(trial);
        this.d.onChange();
        return { ok: true, message: `Connected to ${address}. Found ${n} project${n === 1 ? '' : 's'}.`, collections };
      }
      try {
        collections = (await this.azureClient(trial, address)!.collections()).map((c) => `${address}/${c}`);
      } catch {
        // Listing collections can need extra rights: fall back to the collection that was pasted.
        const pasted = orgUrl(org);
        await this.azureClient(trial, pasted)!.projects();
        collections = [pasted];
      }
      s.setConfig(trial);
      this.d.onChange();
      return { ok: true, message: `Connected to ${address}. Found ${collections.length} collection${collections.length === 1 ? '' : 's'}.`, collections };
    } catch (e) {
      this.authCache = null;
      return { ok: false, message: (e as Error).message, collections: [] };
    }
  }

  async azureCollections(): Promise<string[]> {
    const cfg = this.requireStore().getConfig();
    if (!cfg.azureOrg) return [];
    if (isCloud(cfg.azureOrg)) return [orgUrl(cfg.azureOrg)];
    const server = serverUrl(cfg.azureOrg);
    const names = await this.azureClient(undefined, server)!.collections().catch(() => [] as string[]);
    const used = this.requireStore().projects().map((p) => p.azureCollection).filter(Boolean);
    return [...new Set([...names.map((n) => `${server}/${n}`), ...used])].sort();
  }

  async azureProjects(collection: string): Promise<string[]> {
    const az = this.azureClient(undefined, collection);
    if (!az) throw new Error('Connect Azure DevOps first.');
    return az.projects();
  }

  async azureRepos(collection: string, project: string) {
    const az = this.azureClient(undefined, collection);
    if (!az) throw new Error('Connect Azure DevOps first.');
    return az.repos(project);
  }

  // ---------------- projects and bees ----------------

  inspectFolder(folder: string) {
    return inspectFolder(folder, this.git, this.tf());
  }

  async listBranches(folder: string) {
    if (!(await this.git.isRepo(folder))) return { current: '', local: [], remote: [] };
    return this.git.branches(folder);
  }

  async saveProject(p: Project): Promise<void> {
    const info = await inspectFolder(p.repoPath, this.git, this.tf());
    p.vcs = info.vcs === 'folder' && p.tfvcManual ? 'tfvc' : info.vcs;
    p.tfvcServer = p.vcs === 'tfvc' && !!info.tfvc?.server;
    // Only a Git repository can give the bees their own branch; everything else is worked on directly.
    if (p.vcs !== 'git') p.workMode = 'direct';
    if (p.vcs === 'git' && !p.defaultBranch) p.defaultBranch = await this.git.defaultBranch(p.repoPath);
    const others = this.requireStore()
      .projects()
      .filter((o) => o.id !== p.id && o.workMode === 'direct' && p.workMode === 'direct' && path.resolve(o.repoPath).toLowerCase() === path.resolve(p.repoPath).toLowerCase());
    if (others.length) throw new Error(`Another project (${others[0].name}) already works directly in this folder.`);
    this.requireStore().saveProject(p);
    const linked = linkPendingRules(this.requireStore().getConfig(), p);
    if (linked) this.requireStore().setConfig(linked);
    this.d.onChange();
  }

  /** Who is in a direct-mode folder right now: decides what Get latest will do. */
  syncInfo(id: string): SyncInfo {
    const p = this.projectById(id);
    if (p.workMode !== 'direct') return { openTask: null, busy: null };
    const s = this.requireStore();
    const label = (c: Cell) => (c.workItemId ? '#' + c.workItemId : c.title);
    const mine = s.cells(['queued', 'running', 'approval', 'question', 'escalated', 'honey']).filter((c) => c.projectId === id);
    const owner = mine.find((c) => c.baseRef);
    const running = mine.find((c) => c.baseRef && (c.status === 'running' || this.queen.isActive(c.id)));
    return {
      openTask: owner ? { id: owner.id, title: label(owner), files: -1, conflicts: owner.conflicts?.length ?? 0 } : null,
      busy: running ? label(running) : null
    };
  }

  /**
   * Get the latest now. With no task open in the folder, it simply runs Get Latest / pull. With a
   * task open (direct mode), it sets the bees' changes aside, gets the latest, and puts them back
   * on top, combining files both sides changed; real conflicts wait for the developer (or the
   * policy decides). The server's changes never show up as the bees' changes.
   */
  async syncProject(id: string, policy: MergePolicy = 'ask'): Promise<{ ok: boolean; message: string; conflicts?: number; cellId?: string }> {
    let p = this.projectById(id);
    if (p.vcs === 'folder' && !p.tfvcManual) {
      // Saved before AutoHive could recognise it: look again.
      const info = await this.inspectFolder(p.repoPath).catch(() => null);
      if (info && info.vcs !== 'folder') {
        p = { ...p, vcs: info.vcs };
        this.requireStore().saveProject(p);
      }
    }
    if (p.workMode === 'direct') {
      const info = this.syncInfo(id);
      if (info.busy) return { ok: false, message: `A bee is working in this folder right now (${info.busy}). Sync when it stops, so nothing changes under its feet.` };
      if (info.openTask) return this.getLatestWithTask(info.openTask.id, p, policy);
    }
    const r = await this.runSync(p);
    this.recordSync(p, r);
    return r;
  }

  private recordSync(p: Project, r: { ok: boolean; message: string }) {
    this.requireStore().saveProject({ ...this.projectById(p.id), lastSync: { at: new Date().toISOString(), ok: r.ok, message: r.message } });
    this.requireStore().addEvent(null, `${p.name}: ${r.message}`);
    this.d.onChange();
  }

  private async getLatestWithTask(cellId: string, p: Project, policy: MergePolicy) {
    const s = this.requireStore();
    const cell = s.cell(cellId)!;
    if (cell.conflicts?.length) {
      return { ok: false, message: `${cell.workItemId ? '#' + cell.workItemId : cell.title} still has ${cell.conflicts.length} conflict${cell.conflicts.length === 1 ? '' : 's'} from the last sync. Resolve them first (View changes → Conflicts).`, cellId };
    }
    // Your own edits since the bees stopped stay yours: set them apart before anything moves.
    await this.queen.settleFolder(cell, p, new Set(), 'before Get latest');
    Object.assign(cell, s.cell(cellId));
    const t = await this.queen.tracker(cell, p);
    const label = cell.workItemId ? '#' + cell.workItemId : cell.title;
    // 1. Keep the bees' changes safe in a snapshot, then put their files back as before the task.
    const bees = await t.snapshot(`Task ${label}: changes set aside before Get latest`);
    cell.syncing = bees;
    s.saveCell(cell);
    this.queen.hold(cell.id, true);
    try {
      const files = (await t.list(cell.baseRef!, bees)).map((f) => f.path);
      await t.undo(cell.baseRef!, files);
      // 2. Get latest, exactly as without a task.
      let r: { ok: boolean; message: string };
      try {
        r = await this.runSync(p);
      } catch (e) {
        r = { ok: false, message: (e as Error).message };
      }
      // 3. Put the bees' changes back on top (also when Get latest failed half way).
      return await this.finishGetLatest(cell.id, p, r, policy);
    } finally {
      this.queen.hold(cell.id, false);
    }
  }

  /** Step 3 of Get latest with a task open; also run at start-up if AutoHive closed in the middle of it. */
  async finishGetLatest(cellId: string, p: Project, r: { ok: boolean; message: string }, policy: MergePolicy) {
    const s = this.requireStore();
    let cell = s.cell(cellId)!;
    const t = await this.queen.tracker(cell, p);
    const base = cell.baseRef!;
    const bees = cell.syncing!;
    const team = await t.snapshot(`After Get latest (${r.ok ? 'done' : 'not finished'})`);
    const files = (await t.list(base, bees)).map((f) => f.path);
    const teamChanged = new Set((await t.list(base, team)).map((f) => f.path));
    const m = await mergeBack(t, { base, team, bees }, files, teamChanged, policy);
    cell = s.cell(cellId)!;
    cell.baseRef = team; // from now on, the bees' changes are compared with the folder as the team left it
    cell.mergeRefs = { base, team, bees };
    cell.conflicts = m.conflicts;
    cell.syncing = undefined;
    cell.lastRef = await t.snapshot('After Get latest, with the bees changes back');
    const label = cell.workItemId ? '#' + cell.workItemId : cell.title;
    const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
    const parts = [`${label}: the bees' changes are back (${n(files.length, 'file')})`];
    if (m.combined.length) parts.push(`${n(m.combined.length, 'file')} combined with your team's changes`);
    if (m.settled.length) parts.push(`${n(m.settled.length, 'conflict')} settled by keeping the ${m.settled[0].side === 'team' ? "team's" : "bees'"} version`);
    if (m.conflicts.length) parts.push(`${n(m.conflicts.length, 'conflict')} for you to resolve in View changes → Conflicts`);
    if (m.conflicts.length) cell.note = `${n(m.conflicts.length, 'conflict')} after sync: your team and the bees changed the same lines. Open View changes to choose.`;
    s.saveCell(cell);
    s.addEvent(cell.id, parts.join('; '));
    const message = `${r.message} ${parts.join('; ')}.`;
    this.recordSync(p, { ok: r.ok, message });
    return { ok: r.ok, message, conflicts: m.conflicts.length, cellId };
  }

  async conflictDetail(cellId: string, file: string): Promise<ConflictDetail> {
    const { cell, t } = await this.conflictContext(cellId, file);
    const c = cell.conflicts!.find((x) => x.path === file)!;
    const d = await readConflict(t, cell.mergeRefs!, c);
    const { encoding: _e, ...rest } = d;
    void _e;
    return rest;
  }

  async resolveConflict(cellId: string, file: string, pick: ConflictPick): Promise<void> {
    const { cell, t } = await this.conflictContext(cellId, file);
    const c = cell.conflicts!.find((x) => x.path === file)!;
    const refs = cell.mergeRefs!;
    let how: string;
    if ('side' in pick) {
      t.writeFile(file, await t.blob(pick.side === 'team' ? refs.team : refs.bees, file));
      how = pick.side === 'team' ? "kept the team's version" : "kept the bees' version";
    } else {
      const d = await readConflict(t, refs, c);
      if (c.kind !== 'both') throw new Error('Choose one whole version for this file.');
      t.writeFile(file, Buffer.from(assemble(d.segments, pick.choices), d.encoding));
      const k = (w: string) => pick.choices.filter((x) => x === w).length;
      how = `merged: ${k('team')} from the team, ${k('bees')} from the bees, ${k('both')} both`;
    }
    const s = this.requireStore();
    const now = s.cell(cellId)!;
    now.lastRef = await t.snapshot(`After resolving ${file}`);
    now.conflicts = (now.conflicts ?? []).filter((x) => x.path !== file);
    if (!now.conflicts.length)
      now.note =
        now.status === 'honey'
          ? `All conflicts are resolved. The bees' changes now sit on top of the latest code in your folder: review them, then ${this.projectById(now.projectId).vcs === 'tfvc' ? 'check them in from Visual Studio' : 'commit them yourself'}.`
          : 'All conflicts from the sync are resolved. The bees carry on.';
    else now.note = `${now.conflicts.length} conflict${now.conflicts.length === 1 ? '' : 's'} after sync: open View changes to choose.`;
    s.saveCell(now);
    s.addEvent(now.id, `${now.workItemId ? '#' + now.workItemId : now.title}: ${file}: ${how}`);
    this.d.onChange();
  }

  private async conflictContext(cellId: string, file: string) {
    const cell = this.requireStore().cell(cellId);
    if (!cell) throw new Error('That task no longer exists.');
    if (!cell.mergeRefs || !cell.conflicts?.some((c) => c.path === file)) throw new Error('That conflict is already resolved.');
    if (cell.status === 'running') throw new Error('A bee is working on this task right now.');
    const project = this.projectById(cell.projectId);
    return { cell, project, t: await this.queen.tracker(cell, project) };
  }

  // ---------------- work items ----------------

  private projectById(id: string): Project {
    const p = this.requireStore().projects().find((x) => x.id === id);
    if (!p) throw new Error('That project no longer exists.');
    return p;
  }

  private azureFor(p: Project) {
    if (!p.azureProject) throw new Error(`Link ${p.name} to an Azure DevOps project first (Projects → Edit).`);
    const az = this.azureClient(undefined, p.azureCollection || undefined);
    if (!az) throw new Error('Connect Azure DevOps first (Settings → Connections).');
    return az;
  }

  async myWorkItems(projectId: string): Promise<WorkItemSummary[]> {
    const p = this.projectById(projectId);
    const items = await this.azureFor(p).myWorkItems(p.azureProject, [], 100);
    const s = this.requireStore();
    return items.map((w) => ({ id: w.id, title: w.title, type: w.type, state: w.state, inHive: s.hasWorkItem(p.id, w.id) }));
  }

  async sendWorkItems(projectId: string, ids: number[], opts: NewCellOptions = {}): Promise<number> {
    const p = this.projectById(projectId);
    const s = this.requireStore();
    const fresh = ids.filter((id) => !s.hasWorkItem(p.id, id));
    if (!fresh.length) return 0;
    if (opts.beeIds?.length) {
      const known = new Set(s.bees().filter((b) => b.enabled).map((b) => b.id));
      opts = { ...opts, beeIds: opts.beeIds.filter((id) => known.has(id)) };
      if (!opts.beeIds!.length) throw new Error('Those bees are switched off or no longer exist.');
    }
    const items = await this.azureFor(p).workItems(fresh);
    for (const w of items) {
      const c = this.queen.addCell(p.id, w.title, w.description + (w.url ? `\n\nWork item link: ${w.url}` : ''), w.id, w.type, opts);
      await this.fetchWorkItemFiles(c.id, p, w.id);
    }
    return items.length;
  }

  async fetchWorkItem(projectId: string, id: number): Promise<{ title: string; description: string; type: string }> {
    const p = this.projectById(projectId);
    const [w] = await this.azureFor(p).workItems([id]);
    if (!w) throw new Error(`Work item ${id} was not found.`);
    return { title: w.title, description: w.description, type: w.type };
  }

  async savedQueries(projectId: string) {
    const p = this.projectById(projectId);
    return this.azureFor(p).savedQueries(p.azureProject);
  }

  /** Add a task. With only a work item number, its title and description come from Boards. */
  async newCell(projectId: string, title: string, description: string, workItemId: number | null, opts: NewCellOptions = {}): Promise<string> {
    const p = this.projectById(projectId);
    let kind = 'Task';
    if (workItemId && (!title.trim() || !description.trim()) && p.azureProject) {
      const w = await this.fetchWorkItem(projectId, workItemId);
      title = title.trim() || w.title;
      description = description.trim() || w.description;
      kind = w.type;
    }
    if (opts.beeIds?.length) {
      const known = new Set(this.requireStore().bees().filter((b) => b.enabled).map((b) => b.id));
      opts = { ...opts, beeIds: opts.beeIds.filter((id) => known.has(id)) };
      if (!opts.beeIds!.length) throw new Error('That bee is switched off or no longer exists.');
    }
    const c = this.queen.addCell(projectId, title, description, workItemId, kind, opts);
    if (workItemId && p.azureProject) await this.fetchWorkItemFiles(c.id, p, workItemId);
    return c.id;
  }

  // ---------------- attachments ----------------

  private attachmentsDir(cellId: string): string {
    if (!/^c[0-9a-f]+$/.test(cellId)) throw new Error('Bad task id.');
    return path.join(this.requireDir(), 'cells', cellId, 'attachments');
  }

  attachmentPath(cellId: string, file: string): string {
    const c = this.requireStore().cell(cellId);
    if (!c?.attachments?.some((a) => a.file === file || a.textFile === file)) throw new Error('That attachment does not exist.');
    return path.join(this.attachmentsDir(cellId), file);
  }

  /** Save files for the bees. They read them from the task's attachments folder. */
  async addAttachments(cellId: string, files: { name: string; data: Buffer }[], from: 'you' | 'work item'): Promise<void> {
    const s = this.requireStore();
    const cell = s.cell(cellId);
    if (!cell) throw new Error('That task no longer exists.');
    const dir = this.attachmentsDir(cellId);
    const added = files.map((f) => saveAttachment(dir, f.name, f.data, from));
    const fresh = s.cell(cellId)!;
    fresh.attachments = [...(fresh.attachments ?? []), ...added];
    fresh.updatedAt = new Date().toISOString();
    s.saveCell(fresh);
    s.addEvent(cellId, `${fresh.workItemId ? '#' + fresh.workItemId : fresh.title}: ${added.length} file${added.length === 1 ? '' : 's'} attached${from === 'work item' ? ' from the work item' : ''}`);
    this.d.onChange();
    await this.lookAtAttachments(cellId, added).catch((e) => s.addEvent(cellId, `could not look at the attached files: ${(e as Error).message}`));
  }

  /** Logs: find the errors. Configs: compare with DEV. Both on this PC, without Claude. */
  private async lookAtAttachments(cellId: string, added: Attachment[]): Promise<void> {
    const s = this.requireStore();
    const dir = this.attachmentsDir(cellId);
    let configs = false;
    for (const a of added) {
      const full = path.join(dir, a.file);
      if (isConfigFile(a.name)) {
        configs = true;
        const c = s.cell(cellId)!;
        const att = c.attachments?.find((x) => x.file === a.file);
        if (att) {
          att.env = envFromName(a.name) ?? 'Other';
          s.saveCell(c);
        }
        continue;
      }
      let head = '';
      try {
        const fd = fs.openSync(full, 'r');
        const buf = Buffer.alloc(8192);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        head = buf.subarray(0, n).toString('utf8');
      } catch {
        continue;
      }
      if (!looksLikeLog(a.name, head)) continue;
      const c = s.cell(cellId)!;
      const scan = await scanLog(full, { near: c.logTime });
      const errFile = `errors-${a.file.replace(/\.[^.]+$/, '')}.md`;
      fs.writeFileSync(path.join(dir, errFile), errorsMarkdown(a.name, full, scan, c.logTime));
      const fresh = s.cell(cellId)!;
      const att = fresh.attachments?.find((x) => x.file === a.file);
      if (att) att.errors = { file: errFile, summary: scan.summary, count: scan.groups.reduce((n, g) => n + g.count, 0) };
      s.saveCell(fresh);
      s.addEvent(cellId, `${fresh.workItemId ? '#' + fresh.workItemId : fresh.title}: ${a.name}: ${scan.summary}`);
    }
    if (configs) await this.compareConfigs(cellId);
    this.d.onChange();
  }

  /** The errors found in an attached log (scanned again, so the list is current). */
  async logErrors(cellId: string, file: string): Promise<LogScan> {
    const c = this.requireStore().cell(cellId);
    const a = c?.attachments?.find((x) => x.file === file);
    if (!c || !a) throw new Error('That attachment does not exist.');
    return scanLog(path.join(this.attachmentsDir(cellId), a.file), { near: c.logTime });
  }

  /** Every attached config compared with DEV (and with each other); the bees get config-diff.md. */
  async compareConfigs(cellId: string): Promise<ConfigCompare[]> {
    const s = this.requireStore();
    const c = s.cell(cellId);
    if (!c) throw new Error('That task no longer exists.');
    const p = this.projectById(c.projectId);
    const dir = this.attachmentsDir(cellId);
    const list: ConfigCompare[] = [];
    const cfgs = (c.attachments ?? []).filter((a) => isConfigFile(a.name) && fs.existsSync(path.join(dir, a.file)));
    const flats = cfgs.map((a) => ({ a, ...flattenConfig(path.join(dir, a.file)) }));
    for (const f of flats) {
      const env = f.a.env ?? 'Other';
      const dev = bestMatch(devConfigsFor(p.repoPath, f.a.name), f.flat);
      const att = c.attachments!.find((x) => x.file === f.a.file)!;
      if (!dev) {
        att.config = { summary: 'No matching DEV config found in the project to compare with' };
        continue;
      }
      const rows = compareFlat(f.flat, dev.flat, f.transform);
      const rel = path.relative(p.repoPath, dev.file);
      list.push({ a: env, b: 'DEV', fileA: f.a.name, fileB: rel, rows, partial: f.transform || undefined });
      const changed = rows.filter((r) => r.kind === 'changed').length;
      att.config = {
        summary: rows.length ? `${rows.length} setting${rows.length === 1 ? '' : 's'} differ from DEV${changed && changed !== rows.length ? ` (${changed} changed)` : ''}` : 'Same as DEV',
        against: rel
      };
    }
    // Two or more environments: also with each other (a bug in PROD but not in UAT).
    for (let i = 0; i < flats.length; i++)
      for (let j = i + 1; j < flats.length; j++) {
        const x = flats[i];
        const y = flats[j];
        if ((x.a.env ?? 'Other') === (y.a.env ?? 'Other') || /\.json$/i.test(x.a.name) !== /\.json$/i.test(y.a.name)) continue;
        list.push({ a: y.a.env ?? 'Other', b: x.a.env ?? 'Other', fileA: y.a.name, fileB: x.a.name, rows: compareFlat(y.flat, x.flat, x.transform || y.transform), partial: x.transform || y.transform || undefined });
      }
    const md = path.join(dir, 'config-diff.md');
    if (list.length) fs.writeFileSync(md, compareMarkdown(list));
    else fs.rmSync(md, { force: true });
    s.saveCell(c);
    return list;
  }

  configCompare(cellId: string): Promise<ConfigCompare[]> {
    return this.compareConfigs(cellId);
  }

  async setAttachmentEnv(cellId: string, file: string, env: string): Promise<void> {
    const s = this.requireStore();
    const c = s.cell(cellId);
    const a = c?.attachments?.find((x) => x.file === file);
    if (!c || !a) throw new Error('That attachment does not exist.');
    a.env = env;
    s.saveCell(c);
    await this.compareConfigs(cellId);
    this.d.onChange();
  }

  /** An attachment's full path and the editor to open it at a line (VS Code when it is installed). */
  attachmentAt(cellId: string, file: string): { full: string; code: string | null } {
    const full = this.attachmentPath(cellId, file);
    this.editors();
    return { full, code: this.editorPaths?.code ?? null };
  }

  removeAttachment(cellId: string, file: string): void {
    const s = this.requireStore();
    const c = s.cell(cellId);
    const a = c?.attachments?.find((x) => x.file === file);
    if (!c || !a) return;
    for (const f of [a.file, a.textFile, a.errors?.file].filter(Boolean) as string[]) fs.rmSync(path.join(this.attachmentsDir(cellId), f), { force: true });
    c.attachments = c.attachments!.filter((x) => x.file !== file);
    s.saveCell(c);
    if (isConfigFile(a.name)) void this.compareConfigs(cellId).catch(() => undefined);
    this.d.onChange();
  }

  /** Bring a work item's attached files and pasted pictures along, so the bees can look at them. */
  private async fetchWorkItemFiles(cellId: string, p: Project, workItemId: number): Promise<void> {
    try {
      const az = this.azureFor(p);
      const list = await az.attachmentsOf(workItemId);
      const files: { name: string; data: Buffer }[] = [];
      for (const a of list.slice(0, 20)) {
        try {
          files.push({ name: a.name, data: await az.download(a.url, MAX_ATTACHMENT_BYTES) });
        } catch (e) {
          this.requireStore().addEvent(cellId, `could not download ${a.name}: ${(e as Error).message}`);
        }
      }
      if (files.length) await this.addAttachments(cellId, files, 'work item');
    } catch (e) {
      this.requireStore().addEvent(cellId, `could not read the work item's attachments: ${(e as Error).message}`);
    }
  }

  // ---------------- changes made by the bees ----------------

  /**
   * What a task's changes are compared with, and whether they can still be undone.
   * - Direct mode, open task: the snapshot taken before it started, against the folder now.
   * - Direct mode, closed task: its start snapshot against its end snapshot (or, for tasks from
   *   older versions, the next task's start snapshot), so later work never shows up in it.
   * - Own branch: the work folder against where the branch left the base branch; once the work
   *   folder is removed, the branch itself, read-only.
   */
  private async changeContext(cellId: string) {
    const cell = this.requireStore().cell(cellId);
    if (!cell) throw new Error('That task no longer exists.');
    const project = this.projectById(cell.projectId);
    const open = ['queued', 'running', 'approval', 'question', 'escalated', 'honey'].includes(cell.status);
    const running = cell.status === 'running';
    if (this.queen.modeOf(cell, project) === 'direct') {
      if (!cell.baseRef) return null;
      if (open && !running && !this.queen.isActive(cell.id) && !this.queen.isHeld(cell.id)) {
        // Edits you made yourself (or Get Latest in Visual Studio) since the bees stopped are not theirs.
        await this.queen.settleFolder(cell, project, new Set(), 'when you looked at the changes');
        Object.assign(cell, this.requireStore().cell(cellId));
      }
      const t = await this.queen.tracker(cell, project);
      if (open) return { cell, project, t, base: cell.baseRef, end: undefined, canUndo: !running, note: running ? 'A bee is working on this task right now. Undo is available when it stops.' : null };
      let end = cell.endRef;
      if (!end) {
        const later = this.requireStore()
          .cells()
          .filter((o) => o.projectId === cell.projectId && o.id !== cell.id && o.baseRef && o.startedAt && cell.startedAt && o.startedAt > cell.startedAt)
          .sort((a, b) => a.startedAt!.localeCompare(b.startedAt!))[0];
        end = later?.baseRef;
      }
      if (end && !(await t.hasRef(end))) end = undefined;
      return {
        cell, project, t, base: cell.baseRef, end, canUndo: false,
        note: end
          ? 'This task is finished: these are its own changes. To undo now, use Visual Studio or git.'
          : 'This task is finished. Its end was not recorded, so this compares with your folder as it is now and may include later edits.'
      };
    }
    if (cell.worktree && fs.existsSync(cell.worktree)) {
      const t = await this.queen.tracker(cell, project);
      const base = await this.queen.baseOf(cell, project, t);
      return { cell, project, t, base, end: undefined, canUndo: open && !running, note: running ? 'A bee is working on this task right now. Undo is available when it stops.' : open ? null : 'This task is finished.' };
    }
    if (cell.branch && project.vcs === 'git') {
      const t = (await import('./changes')).ChangeTracker.forWorktree(project.repoPath);
      if (!(await t.hasRef(cell.branch))) return null;
      const base = await t.mergeBase(project.defaultBranch, cell.branch);
      return { cell, project, t, base, end: cell.branch, canUndo: false, note: `Read-only: the work folder was removed. These are the changes on branch ${cell.branch}.` };
    }
    return null;
  }

  async cellChanges(cellId: string): Promise<ChangeSummary> {
    const ctx = await this.changeContext(cellId);
    if (!ctx) return { files: [], canUndo: false, note: 'This task has no changes to show.' };
    return { files: await ctx.t.list(ctx.base, ctx.end), canUndo: ctx.canUndo, note: ctx.note };
  }

  async fileDiff(cellId: string, file: string): Promise<FileDiff> {
    const ctx = await this.changeContext(cellId);
    if (!ctx) throw new Error('This task has no changes to show.');
    return ctx.t.diff(ctx.base, file, ctx.end);
  }

  /** Put the chosen files back as they were before the bees started. */
  async undoFiles(cellId: string, files: string[]): Promise<void> {
    const ctx = await this.changeContext(cellId);
    if (!ctx || !files.length) return;
    const { cell, project, t, base } = ctx;
    if (!ctx.canUndo) throw new Error(ctx.note ?? 'These changes cannot be undone here.');
    await t.undo(base, files);
    const s = this.requireStore();
    if (this.queen.modeOf(cell, project) === 'direct') {
      const now = s.cell(cell.id)!;
      now.lastRef = await t.snapshot('After you undid files');
      s.saveCell(now);
    }
    s.addEvent(cell.id, `${cell.workItemId ? '#' + cell.workItemId : cell.title}: you undid ${files.length} file${files.length === 1 ? '' : 's'}`);
    if (this.queen.modeOf(cell, project) === 'separate') {
      // In a branch, an undo is a commit; a pull request that is already open gets the update.
      await this.git.commitAll(cell.worktree, `AutoHive: undo ${files.length} file${files.length === 1 ? '' : 's'} (by the developer)`);
      if (cell.status === 'honey' && cell.branch) await this.git.push(cell.worktree, cell.branch);
    }
    this.d.onChange();
  }

  // ---------------- storage ----------------

  storageReport() {
    return storageReport(this.requireStore(), this.requireDir());
  }

  async cleanup(o: CleanupOptions) {
    const s = this.requireStore();
    const projects = s.projects();
    const r = await cleanup(s, this.requireDir(), projects, o, {
      removeWorktree: async (projectId, dir) => {
        const p = projects.find((x) => x.id === projectId);
        if (p) await this.git.removeWorktree(p.repoPath, dir);
      }
    });
    if (o.leftoverWorktrees) for (const p of projects.filter((x) => x.vcs === 'git')) await this.git.git(p.repoPath, ['worktree', 'prune']).catch(() => '');
    s.addEvent(null, `Clean-up freed ${(r.freedBytes / 1e6).toFixed(1)} MB${r.removedTasks ? ` and removed ${r.removedTasks} finished tasks` : ''}.`);
    this.d.onChange();
    return r;
  }

  removeProject(id: string): void {
    const s = this.requireStore();
    if (s.cells(['running', 'queued', 'approval', 'question', 'escalated']).some((c) => c.projectId === id)) {
      throw new Error('This project still has cells in the hive. Finish or remove them first.');
    }
    s.deleteProject(id);
    this.d.onChange();
  }

  saveBee(b: Bee): void {
    this.requireStore().saveBee(b);
    this.d.onChange();
  }

  deleteBee(id: string): void {
    this.requireStore().deleteBee(id);
    this.d.onChange();
  }

  beeMarkdown(id: string): { name: string; text: string } | null {
    const b = this.requireStore().bees().find((x) => x.id === id);
    return b ? { name: `${b.id}.md`, text: beeToMarkdown(b) } : null;
  }

  // ---------------- config and outputs ----------------

  saveConfig(c: Partial<Config> & { azurePat?: string }): void {
    const s = this.requireStore();
    const cur = s.getConfig();
    const { azurePat, ...rest } = c;
    const next: Config = { ...cur, ...rest, gates: { ...cur.gates, ...(rest.gates ?? {}) }, azurePatEnc: cur.azurePatEnc };
    if (azurePat) next.azurePatEnc = this.d.secrets.encrypt(azurePat);
    s.setConfig(next);
    this.authCache = null;
    if (rest.gitPath !== undefined && rest.gitPath !== cur.gitPath) void this.checkGit();
    if (rest.paused === false) void this.queen.tick();
    this.d.onChange();
  }

  setPaused(paused: boolean): void {
    this.saveConfig({ paused });
    this.requireStore().addEvent(null, paused ? 'The hive was paused.' : 'The hive is awake.');
  }

  // ---------------- bee steps, rules, previews, reports ----------------

  /** Every bee step of a task with its whole answer, your decisions and replies, and the rules it was given. */
  cellSteps(cellId: string): StepDetail[] {
    const s = this.requireStore();
    const cell = s.cell(cellId);
    if (!cell) throw new Error('That task no longer exists.');
    const runs = s.runs(cellId).filter((r) => !r.ask);
    const thread = cell.thread ?? [];
    return runs.map((r, i) => {
      const next = runs[i + 1];
      let output = '';
      try {
        if (r.outputFile && fs.existsSync(r.outputFile)) output = fs.readFileSync(r.outputFile, 'utf8');
      } catch {
        output = '';
      }
      let rules: string[] = [];
      try {
        rules = JSON.parse(fs.readFileSync(r.logFile.replace(/\.jsonl$/, '.rules.json'), 'utf8'));
      } catch {
        rules = [];
      }
      const inWindow = (at: string) => at >= r.startedAt && (!next || at < next.startedAt);
      return {
        runId: r.id,
        beeId: r.beeId,
        beeName: r.beeName,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        outcome: r.outcome,
        summary: r.summary,
        costUsd: r.costUsd,
        output: output.length > 200_000 ? output.slice(0, 200_000) + '\n\n[…cut: the answer is very long]' : output,
        decisions: (cell.decisions ?? []).filter((d) => (d.runId ? d.runId === r.id : inWindow(d.at))),
        replies: thread.filter((m) => m.from === 'you' && inWindow(m.at)),
        rules,
        dropped: r.dropped || undefined
      };
    });
  }

  /** The rules that apply to a project (built-in first), or all of yours with null. */
  rulesFor(projectId: string | null): Rule[] {
    const cfg = this.requireStore().getConfig();
    if (!projectId) return cfg.rules ?? [];
    return rulesFor(this.projectById(projectId), cfg.rules ?? [], undefined, cfg.builtInRules);
  }

  attachmentPreview(cellId: string, file: string): FilePreview {
    const p = this.attachmentPath(cellId, file);
    const a = this.requireStore().cell(cellId)!.attachments!.find((x) => x.file === file);
    const data = fs.readFileSync(p);
    if (a?.textFile) {
      try {
        return { kind: 'text', name: a.name, text: fs.readFileSync(path.join(path.dirname(p), a.textFile), 'utf8'), note: 'The text of the Word document, as the bees read it. Tables, layout and pictures are not shown.' };
      } catch {
        /* fall through */
      }
    }
    return preview(a?.name ?? file, data);
  }

  previewFile(name: string, data: Buffer): FilePreview {
    return preview(name, data);
  }

  setLimits(cellId: string, limits: string[]): void {
    this.queen.setLimits(cellId, limits);
  }

  finishNoCode(cellId: string, note?: string) {
    return this.queen.finishNoCode(cellId, note);
  }

  /**
   * The summary for the team: what the bug or requirement was, the cause or plan, the solution and
   * the testing. Written once by a quick Claude model from the bees' saved answers, then kept.
   */
  async taskReport(cellId: string, regenerate = false): Promise<string> {
    const s = this.requireStore();
    const cell = s.cell(cellId);
    if (!cell) throw new Error('That task no longer exists.');
    if (cell.report && !regenerate) return cell.report;
    const steps = this.cellSteps(cellId);
    const parts = steps
      .filter((x) => x.output)
      .map((x) => `### ${x.beeName} bee (${x.startedAt.slice(0, 16).replace('T', ' ')})\n${withoutBlocks(x.output).slice(0, 12_000)}`);
    const decisions = (cell.decisions ?? []).map((d) => `- ${d.at.slice(0, 16).replace('T', ' ')} ${d.bee ? `after the ${d.bee} bee` : ''}: ${d.text}`);
    const thread = (cell.thread ?? []).filter((m) => m.from === 'you').map((m) => `- ${m.text.slice(0, 2000)}`);
    let changed: string[] = [];
    try {
      changed = (await this.cellChanges(cellId)).files.map((f) => `${f.path} (+${f.additions} -${f.deletions})`);
    } catch {
      changed = [];
    }
    const bug = cell.isBug ?? /bug/i.test(cell.kind);
    const sections = bug
      ? '## The bug\n## Root cause\n## How it was confirmed\n## Solution\n## Testing\n## Still to check'
      : '## The requirement\n## Options considered\n## Chosen approach\n## Solution\n## Testing\n## Still to check';
    const prompt = [
      'Write a short summary of this finished developer task for the whole team (team lead, QA, other developers). Plain language, no jargon where avoidable, at most about one page.',
      'Use exactly these Markdown sections, in this order, and nothing before the first one:',
      sections,
      'Keep each section to a few sentences or a short list. Only state what the material below supports; write "Not recorded." where it says nothing. Do not invent results.',
      '',
      `Task: ${cell.workItemId ? `work item #${cell.workItemId}, ` : ''}${cell.title}`,
      cell.description.slice(0, 4000),
      '',
      '## What the bees wrote',
      ...parts,
      decisions.length ? '\n## The developer\'s decisions\n' + decisions.join('\n') : '',
      thread.length ? '\n## The developer\'s replies and results\n' + thread.join('\n') : '',
      changed.length ? '\n## Files changed\n' + changed.join('\n') : '',
      cell.level ? `\n## How hard the bees found it\n${cell.level}${cell.levelWhy ? `: ${cell.levelWhy}` : ''}` : '',
      cell.otherReads?.length ? '\n## Other projects the bees read (mention them under the solution or how it was confirmed)\n' + cell.otherReads.map((o) => `- ${o.name}: ${o.files.slice(0, 10).join(', ')}`).join('\n') : ''
    ].join('\n');
    const logs = path.join(this.requireDir(), 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const r = await this.d.runner.run({
      claude: this.claudePath() || 'claude',
      cwd: this.requireDir(),
      prompt,
      model: 'haiku',
      allowedTools: [],
      addDirs: [],
      timeoutMs: 5 * 60_000,
      logFile: path.join(logs, `${cellId}-report.jsonl`),
      signal: new AbortController().signal,
      onActivity: () => undefined
    });
    if (r.isError || !r.text.trim()) throw new Error(`Could not write the summary: ${r.text.slice(0, 300) || 'no answer from Claude Code.'}`);
    const report = r.text.replace(/\n?AUTOHIVE_RESULT[\s\S]*$/, '').trim();
    const fresh = s.cell(cellId)!;
    fresh.report = report;
    fresh.costUsd += r.costUsd;
    s.saveCell(fresh);
    s.addEvent(cellId, `${fresh.workItemId ? '#' + fresh.workItemId : fresh.title}: summary for the team written`);
    this.d.onChange();
    return report;
  }

  /** The summary as a printable page (index.ts turns it into the PDF). */
  async reportHtml(cellId: string, includeCost: boolean): Promise<{ html: string; fileName: string }> {
    const report = await this.taskReport(cellId);
    const s = this.requireStore();
    const cell = s.cell(cellId)!;
    const project = s.projects().find((p) => p.id === cell.projectId);
    let changed: { path: string; additions: number; deletions: number }[] = [];
    try {
      changed = (await this.cellChanges(cellId)).files;
    } catch {
      changed = [];
    }
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const date = (t?: string) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
    const meta = [
      ['Work item', cell.workItemId ? `#${cell.workItemId}` : ''],
      ['Type', cell.isBug ? 'Bug' : cell.isBug === false ? 'Requirement / change' : cell.kind],
      ['Project', project ? `${project.name}${project.azureProject ? ` (${project.azureProject})` : ''}` : ''],
      ['Where', project ? (project.vcs === 'git' ? `branch ${cell.branch || project.workBranch || project.defaultBranch}` : project.repoPath) : ''],
      ['Started', date(cell.startedAt ?? cell.createdAt)],
      ['Finished', date(cell.finishedAt)],
      ...(includeCost ? [['Claude usage', `$${cell.costUsd.toFixed(2)}`]] : [])
    ].filter(([, v]) => v);
    const decisions = (cell.decisions ?? []).filter((d) => d.kind !== 'hint');
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(cell.title)}</title><style>
      @page { size: A4; margin: 18mm 16mm; }
      body { font: 10.5pt/1.5 'Segoe UI', Inter, Arial, sans-serif; color: #1c1a16; }
      header { border-bottom: 3px solid #f5b70a; padding-bottom: 8px; margin-bottom: 14px; }
      .brand { font-size: 9pt; color: #8a8270; letter-spacing: .06em; text-transform: uppercase; }
      h1 { font-size: 18pt; margin: 4px 0 0; line-height: 1.25; }
      table.meta { border-collapse: collapse; margin: 10px 0 4px; font-size: 9.5pt; }
      table.meta td { padding: 2px 14px 2px 0; vertical-align: top; } table.meta td:first-child { color: #8a8270; }
      h2 { font-size: 12.5pt; margin: 16px 0 4px; color: #3b2f05; }
      code, pre { font-family: Consolas, monospace; font-size: 9pt; background: #f6f4ee; border-radius: 4px; }
      code { padding: 0 3px; } pre { padding: 8px 10px; white-space: pre-wrap; word-break: break-word; }
      ul { margin: 4px 0; padding-left: 20px; }
      table.files { border-collapse: collapse; width: 100%; font-size: 9pt; } table.files td { border-bottom: 1px solid #ece8dd; padding: 3px 4px; word-break: break-all; }
      .add { color: #1f7a3a; } .del { color: #b3261e; } footer { margin-top: 18px; font-size: 8.5pt; color: #8a8270; }
    </style></head><body>
      <header><div class="brand">AutoHive · task summary</div><h1>${esc(cell.title)}</h1>
      <table class="meta">${meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table></header>
      ${marked.parse(report, { async: false }) as string}
      ${decisions.length ? `<h2>Decisions</h2><ul>${decisions.map((d) => `<li>${esc(date(d.at))}: ${esc(d.text)}</li>`).join('')}</ul>` : ''}
      ${changed.length ? `<h2>Files changed</h2><table class="files">${changed.map((f) => `<tr><td>${esc(f.path)}</td><td class="add">+${f.additions}</td><td class="del">−${f.deletions}</td></tr>`).join('')}</table>` : ''}
      <footer>Made with AutoHive on ${esc(date(new Date().toISOString()))}. The bees wrote it from their saved work; the developer reviewed the changes.</footer>
    </body></html>`;
    const base = `${cell.workItemId ? cell.workItemId + ' ' : ''}${cell.title}`.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return { html, fileName: `${base || 'AutoHive task'} - summary.pdf` };
  }

  // ---------------- project notes, health, search, related tasks, shelve, usage ----------------

  /** Keep the facts you ticked as the project's notes; drop the rest. */
  saveLearned(cellId: string, keep: string[]): void {
    const s = this.requireStore();
    const cell = s.cell(cellId);
    if (!cell) throw new Error('That task no longer exists.');
    const p = this.projectById(cell.projectId);
    const have = new Set((p.notes ?? []).map((n) => n.text.toLowerCase()));
    const add: ProjectNote[] = keep
      .map((t) => t.trim())
      .filter((t) => t && !have.has(t.toLowerCase()))
      .map((text, i) => ({ id: `n${Date.now().toString(36)}${i}`, text, at: new Date().toISOString(), cellId }));
    if (add.length) s.saveProject({ ...p, notes: [...(p.notes ?? []), ...add] });
    const fresh = s.cell(cellId)!;
    fresh.learned = undefined;
    s.saveCell(fresh);
    if (add.length) s.addEvent(cellId, `${p.name}: ${add.length} fact${add.length === 1 ? '' : 's'} saved to the project's notes`);
    this.d.onChange();
  }

  saveProjectNotes(projectId: string, notes: ProjectNote[]): void {
    const s = this.requireStore();
    s.saveProject({ ...this.projectById(projectId), notes: notes.filter((n) => n.text.trim()) });
    this.d.onChange();
  }

  /** Quick checks before a task starts (no network): a problem stops the task with a clear message. */
  preflight(p: Project): string | null {
    if (!fs.existsSync(p.repoPath)) return `The project folder ${p.repoPath} is not there any more (moved, renamed, or a drive not connected). Fix it in Projects → Edit, then click Retry.`;
    const claude = this.claudePath();
    if ((path.isAbsolute(claude) || /[\\/]/.test(claude)) && !fs.existsSync(claude)) {
      return `Claude Code was not found at ${claude}. It may have been updated to a new folder: open Settings → Connections and click Test (AutoHive finds the newest one), then Retry.`;
    }
    try {
      const st = fs.statfsSync(this.requireDir());
      const free = st.bavail * st.bsize;
      if (free < 300 * 1024 * 1024) return `Only ${Math.round(free / 1024 / 1024)} MB free where the data folder is. Free some space (Settings → Storage and clean-up), then Retry.`;
    } catch {
      /* not every system reports free space */
    }
    return null;
  }

  /** Everything the bees need, checked in one go. full adds the slower network checks and asks Claude Code one word. */
  async healthCheck(full: boolean): Promise<HealthItem[]> {
    const s = this.requireStore();
    const cfg = s.getConfig();
    const out: HealthItem[] = [];
    const claude = this.claudePath();
    const v = await run(claude || 'claude', ['--version'], { timeoutMs: 20_000 }).catch(() => null);
    out.push({ key: 'claude', label: 'Claude Code', ok: !!v && v.code === 0, detail: v && v.code === 0 ? `${v.stdout.trim().split(/\r?\n/)[0]} · ${claude}` : `Not found or not working (${claude || 'claude'}). Settings → Connections → Test.` });
    if (full) {
      const t = await this.testClaude().catch((e) => ({ ok: false, message: (e as Error).message }));
      out.push({ key: 'login', label: 'Claude Code sign-in', ok: t.ok, detail: t.ok ? 'Signed in: it answered a one-word question.' : t.message });
    }
    const projects = s.projects();
    if (projects.some((p) => p.vcs === 'tfvc')) {
      const tf = this.tf();
      out.push({ key: 'tf', label: "Visual Studio's tf.exe", ok: !!tf, detail: tf ?? 'Not found: Sync for TFVC projects needs Visual Studio (Team Explorer). Use Get Latest in Visual Studio instead.' });
    }
    const gi = await this.checkGit();
    out.push({
      key: 'git',
      label: 'Git',
      ok: gi.ok,
      detail: gi.ok
        ? `${gi.version}${gi.path !== 'git' ? ` · ${gi.path}` : ''}`
        : 'Not found. Git is needed: AutoHive uses it privately to record your folder before the bees work. Install Git for Windows (free, no account needed), then Check again.'
    });
    for (const p of projects) {
      const exists = fs.existsSync(p.repoPath);
      out.push({ key: `folder-${p.id}`, label: `${p.name}: folder`, ok: exists, detail: exists ? p.repoPath : `Missing: ${p.repoPath}` });
      if (full && exists && p.vcs === 'git') {
        const r = await run('git', ['ls-remote', '--heads', 'origin'], { cwd: p.repoPath, timeoutMs: 25_000, env: gitEnv() }).catch((e) => ({ code: 1, stdout: '', stderr: (e as Error).message }));
        out.push({ key: `gitauth-${p.id}`, label: `${p.name}: Git sign-in`, ok: r.code === 0, detail: r.code === 0 ? 'The server answered.' : explainGitError((r.stderr || r.stdout).trim().slice(0, 300)) });
      }
    }
    if (full && cfg.azureOrg) {
      const a = await this.azureCollections().then((l) => ({ ok: true, m: `Connected (${l.length} collection${l.length === 1 ? '' : 's'}).` })).catch((e) => ({ ok: false, m: (e as Error).message }));
      out.push({ key: 'azure', label: 'Azure DevOps', ok: a.ok, detail: a.m });
    } else if (!cfg.azureOrg) out.push({ key: 'azure', label: 'Azure DevOps', ok: null, detail: 'Not connected (optional: only needed for work items).' });
    try {
      const st = fs.statfsSync(this.requireDir());
      const free = st.bavail * st.bsize;
      out.push({ key: 'disk', label: 'Free space (data folder)', ok: free > 1024 ** 3, detail: `${(free / 1024 ** 3).toFixed(1)} GB free` });
    } catch {
      out.push({ key: 'disk', label: 'Free space (data folder)', ok: null, detail: 'Could not read.' });
    }
    this.lastHealth = out;
    this.d.onChange();
    return out;
  }
  /** The last Health check, for the red dot on Settings. */
  private lastHealth: HealthItem[] = [];

  private outputCache = new Map<string, { mtime: number; text: string }>();
  private cellText(c: Cell): string {
    const parts = [c.title, c.description, c.workItemId ? `#${c.workItemId} ${c.workItemId}` : '', (c.beeFiles ?? []).join(' '), (c.decisions ?? []).map((d) => d.text).join(' '), (c.thread ?? []).map((m) => m.text).join(' '), c.report ?? '', c.note ?? ''];
    for (const r of this.requireStore().runs(c.id)) {
      if (!r.outputFile) continue;
      try {
        const st = fs.statSync(r.outputFile);
        let hit = this.outputCache.get(r.outputFile);
        if (!hit || hit.mtime !== st.mtimeMs) {
          hit = { mtime: st.mtimeMs, text: fs.readFileSync(r.outputFile, 'utf8').slice(0, 300_000) };
          this.outputCache.set(r.outputFile, hit);
        }
        parts.push(hit.text);
      } catch {
        /* output removed by clean-up */
      }
    }
    return parts.join('\n').toLowerCase();
  }

  /** Tasks whose title, work item, files, answers or your notes contain every word you typed. */
  searchHistory(q: string): string[] {
    const words = q.toLowerCase().split(/\s+/).map((w) => w.replace(/^#/, '')).filter(Boolean);
    if (!words.length) return [];
    return this.requireStore()
      .cells()
      .filter((c) => {
        const t = this.cellText(c);
        return words.every((w) => t.includes(w));
      })
      .map((c) => c.id);
  }

  /** Earlier tasks of the same project that mention the same code names (procedures, classes, files). */
  relatedTasks(cellId: string): { id: string; title: string; why: string }[] {
    const s = this.requireStore();
    const cell = s.cell(cellId);
    if (!cell) return [];
    const words = codeWords(`${cell.title}\n${cell.description}`);
    if (!words.length) return [];
    const scored = s
      .cells()
      .filter((c) => c.id !== cell.id && c.projectId === cell.projectId && c.createdAt < cell.createdAt && c.status !== 'cancelled')
      .map((c) => {
        const t = this.cellText(c);
        const hits = words.filter((w) => t.includes(w));
        return { c, hits };
      })
      .filter((x) => x.hits.length > 0)
      .sort((a, b) => b.hits.length - a.hits.length || b.c.createdAt.localeCompare(a.c.createdAt))
      .slice(0, 3);
    return scored.map(({ c, hits }) => ({ id: c.id, title: `${c.workItemId ? '#' + c.workItemId + ' ' : ''}${c.title}`, why: `mentions ${hits.slice(0, 4).join(', ')}` }));
  }

  /** The related tasks as lines for the bees (found once per task, then kept). */
  async relatedLines(cell: Cell): Promise<string[]> {
    const s = this.requireStore();
    let ids = cell.related;
    if (!ids) {
      ids = this.relatedTasks(cell.id).map((r) => r.id);
      const fresh = s.cell(cell.id);
      if (fresh) {
        fresh.related = ids;
        s.saveCell(fresh);
      }
      cell.related = ids;
    }
    return ids
      .map((id) => s.cell(id))
      .filter((c): c is Cell => !!c)
      .map((c) => {
        const status = c.status === 'merged' ? 'done' : c.status;
        const summary = (c.report?.match(/## (?:Root cause|Solution)\s*\n([^#]+)/)?.[1] ?? c.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
        const files = (c.beeFiles ?? []).slice(0, 6).join(', ');
        return `${c.workItemId ? '#' + c.workItemId + ' ' : ''}${c.title} (${status}, ${c.createdAt.slice(0, 10)})${summary ? `: ${summary}` : ''}${files ? ` Files: ${files}.` : ''}`;
      });
  }

  /** TFVC: park the bees' changes in a shelveset for review. Never automatic; nothing is checked in. */
  async shelve(cellId: string, name: string, comment: string): Promise<string> {
    const s = this.requireStore();
    const cell = s.cell(cellId);
    if (!cell) throw new Error('That task no longer exists.');
    const p = this.projectById(cell.projectId);
    if (p.vcs !== 'tfvc') throw new Error('Shelving is for TFVC projects.');
    const tf = this.tf();
    if (!tf) throw new Error("Visual Studio's tf.exe was not found, so AutoHive cannot shelve. Shelve from Visual Studio's Pending Changes instead.");
    if (!name.trim() || /[\\/:<>|"?*;]/.test(name)) throw new Error('Give the shelveset a name without \\ / : < > | " ? * ;');
    const ch = await this.cellChanges(cellId);
    if (!ch.files.length) throw new Error('This task has no changes to shelve.');
    const added = ch.files.filter((f) => f.status === 'added').map((f) => f.path);
    if (added.length) {
      const a = await tfAdd(tf, p.repoPath, added);
      if (!a.ok) throw new Error(`Could not add the new files: ${a.message}`);
    }
    const r = await tfShelve(tf, p.repoPath, name.trim(), comment.trim(), ch.files.map((f) => f.path));
    if (!r.ok) throw new Error(r.message);
    const fresh = s.cell(cellId)!;
    fresh.shelvesets = [...(fresh.shelvesets ?? []), { name: name.trim(), at: new Date().toISOString() }];
    s.saveCell(fresh);
    s.addEvent(cellId, `${fresh.workItemId ? '#' + fresh.workItemId : fresh.title}: ${r.message}`);
    this.d.onChange();
    return r.message;
  }

  allowMoreCost(cellId: string): void {
    this.queen.allowMoreCost(cellId);
  }

  private editorPaths?: { vs: string | null; code: string | null };
  editors(): { vs: boolean; code: boolean } {
    this.editorPaths ??= { vs: findDevenv(), code: findVsCode() };
    return { vs: !!this.editorPaths.vs, code: !!this.editorPaths.code };
  }

  /** Open a changed file at its line. Returns a short note for the screen. */
  async openInEditor(cellId: string, file: string, line: number | undefined, which: 'vs' | 'code' | 'default'): Promise<string> {
    const c = this.requireStore().cell(cellId);
    const p = c && this.projectById(c.projectId);
    if (!c || !p) throw new Error('That task no longer exists.');
    const direct = (c.workMode ?? p.workMode) === 'direct';
    const root = direct ? p.repoPath : c.worktree;
    if (!root) throw new Error('This task has no work folder.');
    const full = path.resolve(root, file);
    if (!full.startsWith(path.resolve(root)) || !fs.existsSync(full)) throw new Error('That file is not in the folder (it may have been removed).');
    this.editors();
    const where = direct ? '' : ' (the bees’ copy, in their work folder)';
    if (which === 'vs' && this.editorPaths?.vs) {
      openInEditor('vs', this.editorPaths.vs, full, line);
      return `Opening ${path.basename(full)} in Visual Studio${where}.`;
    }
    if (which === 'code' && this.editorPaths?.code) {
      openInEditor('code', this.editorPaths.code, full, line);
      return `Opening ${path.basename(full)} in VS Code${where}.`;
    }
    await this.d.openPath?.(full);
    return `Opening ${path.basename(full)}${where}.`;
  }

  /** Version and details for the About page (and Copy details). */
  async about(): Promise<AboutInfo> {
    const claude = this.claudePath();
    const v = await run(claude || 'claude', ['--version'], { timeoutMs: 15_000 }).catch(() => null);
    const tf = this.tf();
    const dir = this.appSettings.dataDir ?? '';
    let builtOn = '';
    try {
      builtOn = fs.statSync(this.d.appPath ?? __dirname).mtime.toISOString();
    } catch {
      builtOn = '';
    }
    return {
      version: this.d.version,
      builtOn,
      claude: v && v.code === 0 ? `${v.stdout.trim().split(/\r?\n/)[0]} · ${claude || 'claude'}` : `Not found (${claude || 'claude'})`,
      git: this.gitInfo.ok ? `${this.gitInfo.version}${this.gitInfo.path !== 'git' ? ` · ${this.gitInfo.path}` : ''}` : 'Not found',
      tf: tf ?? 'Not found',
      electron: process.versions.electron ?? '',
      chromium: process.versions.chrome ?? '',
      node: process.versions.node,
      windows: `${os.type()} ${os.release()}${typeof os.version === 'function' ? ` (${os.version()})` : ''}`,
      dataFolder: dir,
      logFolder: dir ? path.join(dir, 'logs') : ''
    };
  }

  /**
   * The morning summary: what happened since you last looked (Semi/Full auto only). Null when
   * nothing happened, it is switched off, or the hive is in Manual mode.
   */
  morningSummary(now = new Date()): { title: string; body: string } | null {
    if (!this.store) return null;
    const cfg = this.store.getConfig();
    if (!cfg.morningSummary || cfg.mode === 'manual' || cfg.notify === false || !cfg.lastSeenAt) return null;
    const since = Date.parse(cfg.lastSeenAt);
    if (!(since > 0) || now.getTime() - since < 6 * 3600_000) return null;
    const after = (iso?: string) => !!iso && Date.parse(iso) > since;
    const cells = this.store.cells();
    const ready = cells.filter((c) => c.status === 'honey' && after(c.finishedAt ?? c.updatedAt)).length;
    const asks = cells.filter((c) => (c.status === 'question' || c.status === 'approval') && !c.later && after(c.updatedAt)).length;
    const stuck = cells.filter((c) => c.status === 'escalated' && !c.later && after(c.updatedAt)).length;
    const later = cells.filter((c) => c.later && !['merged', 'handed', 'cancelled'].includes(c.status)).length;
    const cost = this.store.runs().filter((r) => after(r.startedAt)).reduce((n, r) => n + (r.costUsd || 0), 0);
    if (!ready && !asks && !stuck && cost === 0) return null;
    const parts = [
      ready && `${ready} ${ready === 1 ? 'task' : 'tasks'} ready for review`,
      asks && `${asks} ${asks === 1 ? 'question or OK' : 'questions or OKs'} for you`,
      stuck && `${stuck} stuck`,
      later && `${later} postponed`
    ].filter(Boolean);
    const when = new Date(since);
    const day = when.toDateString() === new Date(now.getTime() - 86_400_000).toDateString() ? 'yesterday' : when.toLocaleDateString([], { weekday: 'long' });
    const at = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return { title: `Since ${day} ${at}`, body: `${parts.join(', ') || 'The bees worked'} · $${cost.toFixed(2)} used` };
  }

  /** You looked at AutoHive (the window got or lost focus). */
  seen(now = new Date()): void {
    if (this.store) this.store.setConfig({ ...this.store.getConfig(), lastSeenAt: now.toISOString() });
  }

  /** Spelling settings (defaults before a data folder is chosen). */
  typing(): Config['typing'] {
    return this.store?.getConfig().typing ?? { underline: true, autocorrect: true, words: [] };
  }

  /** "Add to dictionary": kept in My words (Settings → General → Typing). */
  addWord(word: string): void {
    const w = word.trim();
    if (!w || !this.store) return;
    const t = this.typing();
    if (!t.words.includes(w)) this.saveConfig({ typing: { ...t, words: [...t.words, w].slice(-500) } });
  }

  /** The PC woke up. */
  onWake(): void {
    if (this.store) this.queen.onWake();
  }

  sendToCoder(cellId: string, text: string): void {
    this.queen.sendToCoder(cellId, text);
  }

  /** The task stopped on read-only files: check them out with tf, then carry on. */
  async checkoutAndRetry(cellId: string): Promise<{ ok: boolean; message: string }> {
    const c = this.requireStore().cell(cellId);
    if (!c) throw new Error('That task no longer exists.');
    const p = this.projectById(c.projectId);
    const files = c.stop?.files ?? [];
    if (!p || !files.length) throw new Error('There are no files to check out for this task.');
    const tf = this.tf();
    if (!tf) return { ok: false, message: "Visual Studio's tf.exe was not found. Check the files out in Visual Studio (Source Control Explorer → Check Out for Edit), then click Retry." };
    const r = await tfCheckout(tf, p.repoPath, files);
    if (r.ok) this.queen.retry(cellId, '');
    return r;
  }

  /** The project's CLAUDE.md: Claude Code reads it by itself, so it is shown in the project. */
  projectInstructions(projectId: string): { file: string; text: string } | null {
    const p = this.projectById(projectId);
    if (!p) return null;
    for (const f of ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']) {
      const full = path.join(p.repoPath, f);
      try {
        if (fs.existsSync(full)) return { file: f, text: fs.readFileSync(full, 'utf8').slice(0, 20_000) };
      } catch {
        /* unreadable: treat as none */
      }
    }
    return null;
  }

  chat(cellId: string, text: string, files: string[] = []): void {
    this.queen.chat(cellId, text, files);
  }

  setDepth(cellId: string, depth: Depth): void {
    this.queen.setDepth(cellId, depth);
  }

  grantAccess(cellId: string, requestId: string, answer: 'task' | 'always' | 'deny', folder?: string, name?: string): void {
    this.queen.grantAccess(cellId, requestId, answer, folder, name);
  }

  findProjectFolders(name: string): AccessRequest['candidates'] {
    return findProjectFolders(name, this.requireStore().projects());
  }

  /**
   * A clearer wording for a rule: a quick Claude model (Haiku) rewrites what you typed as one or two
   * clear sentences, keeping its meaning and every name. If Claude cannot answer, your words stay.
   */
  async improveRule(text: string): Promise<{ ok: boolean; text: string; note: string }> {
    const typed = text.trim();
    if (!typed) return { ok: false, text: typed, note: 'Write the rule first.' };
    const prompt = [
      'Rewrite this rule for AI developer agents ("bees") as one or two clear, grammatical sentences in plain English.',
      'Keep the exact meaning. Keep every name, table, procedure, folder, environment and condition. Do not add new requirements or examples, and do not soften or strengthen it.',
      'Write it as an instruction (for example "Always ...", "Never ...", "We ..."). If the rule is already clear, return it with only the grammar fixed.',
      'Answer with the rewritten rule only: no quotes, no heading, no explanation.',
      '',
      'Context: the developer works at a software company; environments are DEV, QA, UAT and PROD; code moves DEV → QA → UAT → PROD.',
      '',
      'The rule as typed:',
      typed
    ].join('\n');
    const logs = path.join(this.requireDir(), 'logs');
    fs.mkdirSync(logs, { recursive: true });
    try {
      const r = await this.d.runner.run({
        claude: this.claudePath() || 'claude',
        cwd: this.requireDir(),
        prompt,
        model: 'haiku',
        allowedTools: [],
        addDirs: [],
        timeoutMs: 2 * 60_000,
        logFile: path.join(logs, 'rule-wording.jsonl'),
        signal: new AbortController().signal,
        onActivity: () => undefined
      });
      const out = r.text
        .replace(/\n?AUTOHIVE_RESULT[\s\S]*$/, '')
        .trim()
        .replace(/^["“']+|["”']+$/g, '')
        .trim();
      if (r.isError || !out) return { ok: false, text: typed, note: `Claude could not suggest a wording (${(r.text || 'no answer').slice(0, 160)}). Your words are kept.` };
      return { ok: true, text: out.slice(0, 1200), note: '' };
    } catch (e) {
      return { ok: false, text: typed, note: `Claude could not suggest a wording (${(e as Error).message}). Your words are kept.` };
    }
  }

  // ---------------- 0.9 ----------------

  giveTo(cellId: string, beeId: string, note: string): string {
    return this.queen.giveTo(cellId, beeId, note);
  }
  editMessage(cellId: string, messageId: string, text: string): Promise<void> {
    return this.queen.editMessage(cellId, messageId, text);
  }
  editImpact(cellId: string, messageId: string) {
    return this.queen.editImpact(cellId, messageId);
  }
  redoStep(cellId: string, beeId: string, note: string): Promise<void> {
    return this.queen.redoStep(cellId, beeId, note);
  }
  redoImpact(cellId: string, beeId: string) {
    return this.queen.redoImpact(cellId, beeId);
  }
  dismissRuleOffer(cellId: string): void {
    this.queen.dismissRuleOffer(cellId);
  }
  askAbout(cellId: string, question: string, about?: { file: string; line?: number; hunk?: string }): void {
    this.queen.askAbout(cellId, question, about);
  }

  /** A check-in comment for the task's changes: work item, title, one-line summary, files. Made here, no Claude. */
  async checkinComment(cellId: string): Promise<string> {
    const s = this.requireStore();
    const c = s.cell(cellId);
    if (!c) throw new Error('That task no longer exists.');
    const p = this.projectById(c.projectId);
    const files = (await this.cellChanges(cellId).catch(() => ({ files: [] as { path: string }[] }))).files.map((f) => f.path);
    const runs = s.runs(cellId).filter((r) => !r.dropped && !r.ask && !r.chat && r.summary);
    const pick = [...runs].reverse().find((r) => /reporter/.test(r.beeId)) ?? [...runs].reverse().find((r) => /coder|lead-code/.test(r.beeId)) ?? runs.at(-1);
    let summary = (pick?.summary ?? c.title).replace(/\s+/g, ' ').trim();
    summary = (/^(.{12,}?[.!?])(\s|$)/.exec(summary)?.[1] ?? summary).replace(/[.!?]$/, '');
    if (summary.length > 140) summary = summary.slice(0, 137).replace(/\s+\S*$/, '') + '…';
    const names = files.map((f) => path.basename(f));
    const fileText = names.length ? (names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3} more` : names.join(', ')) : '';
    const format = p.checkinFormat?.trim() || (c.workItemId ? '#{id} {title}: {summary} ({files})' : '{title}: {summary} ({files})');
    return format
      .replace(/\{id\}/g, c.workItemId ? String(c.workItemId) : '')
      .replace(/\{title\}/g, c.title)
      .replace(/\{summary\}/g, summary)
      .replace(/\{files\}/g, fileText)
      .replace(/\s*\(\)/g, '')
      .replace(/^#\s+/, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  /** A stand-up note from your tasks: yesterday (the last working day), today, and what you are waiting on. */
  standup(now = new Date()): string {
    const s = this.requireStore();
    const cells = s.cells();
    const runs = s.runs();
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    const prev = new Date(day);
    do prev.setDate(prev.getDate() - 1);
    while (prev.getDay() === 0 || prev.getDay() === 6);
    const from = prev.getTime();
    const to = day.getTime();
    const tag = (c: Cell) => (c.workItemId ? `#${c.workItemId} ` : '');
    const short = (t: string) => (t.length > 70 ? t.slice(0, 67).replace(/\s+\S*$/, '') + '…' : t);
    const inDay = (iso?: string) => !!iso && Date.parse(iso) >= from && Date.parse(iso) < to;
    const worked = cells.filter((c) => runs.some((r) => r.cellId === c.id && !r.ask && inDay(r.startedAt)) || inDay(c.finishedAt));
    const what = (c: Cell): string => {
      if (['merged'].includes(c.status) && inDay(c.finishedAt)) return c.isBug ? 'fixed' : 'finished';
      if (c.status === 'honey') return c.isBug === false ? 'built, ready for review:' : 'fix ready for review:';
      if (c.status === 'handed') return 'worked on (taken over):';
      const ran = runs.filter((r) => r.cellId === c.id && !r.ask && !r.dropped && inDay(r.startedAt)).map((r) => r.beeId);
      if (ran.some((b) => /plan/.test(b))) return 'planned';
      if (ran.some((b) => /investigat/.test(b))) return 'investigated';
      return 'worked on';
    };
    const lines: string[] = [];
    const dayName = prev.toLocaleDateString('en-GB', { weekday: 'long' });
    const yesterday = new Date(day.getTime() - 86_400_000).getDay() === prev.getDay() ? 'Yesterday' : `${dayName}`;
    lines.push(`${yesterday}:`);
    if (worked.length) for (const c of worked.slice(0, 12)) lines.push(`- ${tag(c)}${what(c)} ${short(c.title)}`.replace(/: (?=\S)/, ': '));
    else lines.push('- (nothing in AutoHive)');
    lines.push('', 'Today:');
    const open = cells.filter((c) => ['running', 'queued', 'approval', 'question', 'escalated', 'honey'].includes(c.status) && !c.later && !c.deleteAt);
    const postponed = cells.filter((c) => c.later && !['merged', 'handed', 'cancelled'].includes(c.status));
    const todayLines = open.slice(0, 12).map((c) => {
      const st =
        c.status === 'honey' ? 'review and check in' : c.status === 'question' ? 'answer the bees' : c.status === 'approval' ? 'decide on the plan or fix' : c.status === 'escalated' ? 'unblock' : 'in progress';
      return `- ${tag(c)}${short(c.title)} (${st})`;
    });
    lines.push(...(todayLines.length ? todayLines : ['- (nothing open in AutoHive)']));
    // Waiting on others: DB team requests, config change requests, read-only files to check out.
    const waiting: string[] = [];
    for (const c of open) {
      let text = '';
      for (const r of runs.filter((x) => x.cellId === c.id && !x.dropped && x.outputFile)) {
        try {
          text += fs.readFileSync(r.outputFile!, 'utf8').slice(0, 200_000);
        } catch {
          /* removed */
        }
      }
      for (const req of parseRequests(text).slice(0, 2)) waiting.push(`- DB team: ${short(req.title)} (${tag(c).trim() || short(c.title)})`);
      if (/```autohive-config/.test(text)) waiting.push(`- Deployment team: a config change for ${tag(c).trim() || short(c.title)}`);
      if (c.stop?.action === 'checkout') waiting.push(`- Check out: ${c.stop.why} (${tag(c).trim() || short(c.title)})`);
    }
    if (waiting.length) lines.push('', 'Waiting on:', ...waiting.slice(0, 8));
    if (postponed.length)
      lines.push(
        '',
        'Later:',
        ...postponed.slice(0, 8).map((c) => {
          const until = c.later!.until ? new Date(c.later!.until).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'no date';
          return `- ${tag(c)}${short(c.title)} (until ${until}${c.later!.note ? `, ${c.later!.note}` : ''})`;
        })
      );
    return lines.join('\n');
  }

  // ---------------- remove, delete, later, sketches ----------------

  removeCell(cellId: string): Promise<void> {
    return this.queen.remove(cellId);
  }
  restoreCell(cellId: string): void {
    this.queen.restore(cellId);
  }
  deleteCell(cellId: string, alsoBranch = false, undoMs?: number): Promise<void> {
    return this.queen.deleteTask(cellId, alsoBranch, undoMs);
  }
  undoDelete(cellId: string): void {
    this.queen.undoDelete(cellId);
  }
  postpone(cellId: string, until: string | null, note: string, finishStep = false): Promise<void> {
    return this.queen.postpone(cellId, until, note, finishStep);
  }
  bringBack(cellId: string): void {
    this.queen.bringBack(cellId);
  }

  stopTask(cellId: string): Promise<void> {
    return this.queen.stopTask(cellId);
  }

  useVersion(cellId: string, runId: string): void {
    this.queen.useVersion(cellId, runId);
  }

  /** A bee's UI sketch written as a sealed file (no network) in the task's folder; returns its path. */
  mockupFile(cellId: string, runId: string, index: number): string {
    const s = this.requireStore();
    const c = s.cell(cellId);
    const run = s.runs(cellId).find((r) => r.id === runId);
    if (!c || !run?.outputFile || !fs.existsSync(run.outputFile)) throw new Error('That sketch is no longer there.');
    const m = parseMockups(fs.readFileSync(run.outputFile, 'utf8'))[index];
    if (!m) throw new Error('That sketch is no longer there.');
    const dir = path.join(this.requireDir(), 'cells', cellId, 'mockups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${runId}-${index}-${m.name.replace(/[^\w-]+/g, '-').toLowerCase()}.html`);
    fs.writeFileSync(file, sealMockup(m.html));
    return file;
  }

  // ---------------- back up and share your setup ----------------

  setupBackup(): { name: string; text: string } {
    const s = this.requireStore();
    const j = makeSetup(s.getConfig(), s.bees(), s.projects(), this.d.version);
    return { name: `AutoHive setup ${new Date().toISOString().slice(0, 10)}.autohive`, text: JSON.stringify(j, null, 2) };
  }

  setupPreview(file: string): SetupPreview {
    const s = this.requireStore();
    return previewSetup(file, readSetup(file), s.getConfig(), s.bees(), s.projects());
  }

  importSetup(file: string, choices: ImportChoices): string {
    const s = this.requireStore();
    const r = applySetup(readSetup(file), choices, s.getConfig(), s.bees(), s.projects());
    for (const b of r.bees) s.saveBee(b);
    s.setConfig(r.cfg);
    s.addEvent(null, r.said);
    this.d.onChange();
    return r.said;
  }

  // ---------------- Test my setup ----------------

  private rewindTest: SetupTestItem | null = null;

  /** One line of Test my setup, tried on this PC. */
  async testSetup(key: string): Promise<SetupTestItem> {
    const health = async (k: string, label: string): Promise<SetupTestItem> => {
      const h = (this.lastHealth.length ? this.lastHealth : await this.healthCheck(false)).find((x) => x.key === k);
      return { key, label, ok: h?.ok ?? null, detail: h?.detail ?? 'Not checked.' };
    };
    switch (key) {
      case 'claude':
        return this.testConversation();
      case 'rewind':
        return this.rewindTest ?? { key, label: 'Taking a conversation back (Edit and resend, Redo)', ok: null, detail: 'Run the Claude test first.' };
      case 'tf':
        return this.testTf();
      case 'notify':
        this.d.notify?.('AutoHive test', 'This is the test notification from Test my setup.');
        return { key, label: 'Windows notification', ok: null, detail: 'A test notification was shown.', ask: 'Did you see a notification from AutoHive?' };
      case 'editor': {
        this.editors();
        const dir = path.join(this.requireDir(), 'tmp');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'AutoHive test - line 5.txt');
        fs.writeFileSync(file, Array.from({ length: 12 }, (_, i) => (i === 4 ? 'Line 5: AutoHive opened the file here.' : `Line ${i + 1}`)).join('\r\n'));
        if (this.editorPaths?.code) openInEditor('code', this.editorPaths.code, file, 5);
        else if (this.editorPaths?.vs) openInEditor('vs', this.editorPaths.vs, file, 5);
        else {
          // Not awaited: opening hands the file to Windows, and nothing here depends on it.
          void Promise.resolve(this.d.openPath?.(file)).catch(() => undefined);
          return { key, label: 'Open at a line (Visual Studio, VS Code)', ok: null, detail: 'Neither Visual Studio nor VS Code was found: files open with their usual program, at the top.' };
        }
        const which = this.editorPaths?.code ? 'VS Code' : 'Visual Studio';
        return { key, label: 'Open at a line (Visual Studio, VS Code)', ok: null, detail: `Found ${[this.editorPaths?.vs && 'Visual Studio', this.editorPaths?.code && 'VS Code'].filter(Boolean).join(' and ')}. A test file was opened in ${which}.`, ask: `Did ${which} open the test file at line 5?` };
      }
      case 'git':
        await this.healthCheck(false);
        return health('git', 'Git');
      case 'azure':
        return health('azure', 'Azure DevOps');
      case 'disk':
        return health('disk', 'Free space');
      default:
        return { key, label: key, ok: null, detail: 'Unknown test.' };
    }
  }

  /** Two tiny turns with Claude (Haiku): it must remember the first in the second, then the same from a copy. */
  private async testConversation(): Promise<SetupTestItem> {
    const claude = this.claudePath() || 'claude';
    const dir = path.join(this.requireDir(), 'tmp', 'setup-test');
    fs.mkdirSync(dir, { recursive: true });
    const label = 'Claude carries on a conversation';
    const turn = async (args: string[], input: string) => {
      const r = await run(claude, ['-p', '--output-format', 'json', '--model', 'haiku', ...args], { input, cwd: dir, timeoutMs: 120_000 });
      try {
        const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() ?? '{}') as { result?: string; is_error?: boolean; total_cost_usd?: number };
        return { ok: !j.is_error && r.code === 0, text: String(j.result ?? ''), cost: Number(j.total_cost_usd ?? 0) };
      } catch {
        return { ok: false, text: (r.stderr || r.stdout || 'No answer from Claude Code.').trim().slice(0, 300), cost: 0 };
      }
    };
    const id = randomUUID();
    const a = await turn(['--session-id', id], 'Remember this word for later: hexagon. Reply with OK only.');
    if (!a.ok) {
      this.rewindTest = { key: 'rewind', label: 'Taking a conversation back (Edit and resend, Redo)', ok: null, detail: 'Not tried: Claude did not answer.' };
      return { key: 'claude', label, ok: false, detail: a.text || 'Claude did not answer. Check the sign-in (Settings → Connections → Test).' };
    }
    const b = await turn(['--resume', id], 'What word did I ask you to remember? Reply with the word only.');
    const remembers = b.ok && /hexagon/i.test(b.text);
    let cost = a.cost + b.cost;
    // The copy AutoHive makes before each turn: continued as a new conversation, it must remember too.
    const copy = path.join(dir, `${id}.copy.jsonl`);
    let back = false;
    if (copySession(id, copy)) {
      const id2 = randomUUID();
      if (restoreSession(copy, id, id2)) {
        const c = await turn(['--resume', id2], 'What word did I ask you to remember? Reply with the word only.');
        back = c.ok && /hexagon/i.test(c.text);
        cost += c.cost;
      }
    }
    this.rewindTest = {
      key: 'rewind',
      label: 'Taking a conversation back (Edit and resend, Redo)',
      ok: back ? true : null,
      detail: back
        ? 'Works: after an edit or a redo, the bee really forgets what came after.'
        : 'Not on this PC: after an edit or a redo, AutoHive tells the bee that the old message no longer counts (nearly the same result).'
    };
    return {
      key: 'claude',
      label,
      ok: remembers,
      detail: remembers
        ? `Signed in, and the second turn remembered the first (cost $${cost.toFixed(3)}). The Lead bee, Continue, Ask and Give to another bee can carry on conversations.`
        : `Claude answered, but did not remember the first turn (${b.text.slice(0, 120) || 'no answer'}). Tasks still work: the bees start new conversations with the whole task.`
    };
  }

  private async testTf(): Promise<SetupTestItem> {
    const label = "Visual Studio's tf.exe";
    const tfvc = this.requireStore()
      .projects()
      .filter((p) => p.vcs === 'tfvc' && fs.existsSync(p.repoPath));
    const tf = this.tf();
    if (!tfvc.length) return { key: 'tf', label, ok: null, detail: tf ? `Found (${tf}). No TFVC project to try it on.` : 'No TFVC project, so not needed.' };
    if (!tf) return { key: 'tf', label, ok: false, detail: 'Not found: Get Latest, Shelve and Check out for TFVC projects need Visual Studio (Team Explorer).' };
    const p = tfvc[0];
    // Read-only: what is pending in the workspace. Nothing is changed on the server.
    const r = await run(tf, ['status', p.repoPath, '/recursive', '/noprompt'], { cwd: p.repoPath, timeoutMs: 90_000 }).catch((e) => ({ code: 1, stdout: '', stderr: (e as Error).message }));
    const out = `${r.stdout}\n${r.stderr}`;
    if (r.code === 0 || /no pending changes/i.test(out))
      return { key: 'tf', label, ok: true, detail: `Works and is signed in: it read the workspace of ${p.name} (nothing was changed on the server).${p.tfvcServer ? ' Server workspace: Check out and retry can check files out.' : ''}` };
    const why = /TF30063|not authorized|401/i.test(out)
      ? 'Not signed in to the TFS server: open Visual Studio, connect to the server once (Team Explorer), then test again.'
      : /TF14061|workspace .* does not exist|unable to determine the workspace/i.test(out)
        ? `It does not know ${p.repoPath} as a workspace folder: open the folder's workspace in Visual Studio once, then test again.`
        : out.trim().split(/\r?\n/)[0]?.slice(0, 200) || 'It did not answer.';
    return { key: 'tf', label, ok: false, detail: why };
  }

  saveSetupTest(items: SetupTestItem[]): void {
    this.saveConfig({ setupTest: { at: new Date().toISOString(), items } });
  }

  readOutput(cellId: string, name: string): string {
    if (!/^[\w.-]+$/.test(name)) throw new Error('Bad file name.');
    const f = path.join(this.requireDir(), 'cells', cellId, name);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  }

  outputFiles(cellId: string): string[] {
    const dir = path.join(this.requireDir(), 'cells', cellId);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort() : [];
  }
}

/** What the preview window shows for a file: pictures and PDFs as data, text as text. */
export function preview(name: string, data: Buffer): FilePreview {
  const ext = path.extname(name).toLowerCase();
  const mime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
  if (mime[ext]) return { kind: 'image', name, dataUrl: `data:${mime[ext]};base64,${data.toString('base64')}` };
  if (ext === '.pdf') return { kind: 'pdf', name, dataUrl: `data:application/pdf;base64,${data.toString('base64')}` };
  if (ext === '.docx') {
    const t = docxText(data);
    return t ? { kind: 'text', name, text: t, note: 'The text of the Word document, as the bees read it. Tables, layout and pictures are not shown.' } : { kind: 'none', name, note: 'This Word file has no readable text.' };
  }
  if (ext === '.md' || ext === '.markdown') return { kind: 'markdown', name, text: data.toString('utf8').slice(0, 500_000) };
  if (kindOf(name) === 'text' || data.subarray(0, 8000).indexOf(0) < 0) return { kind: 'text', name, text: data.toString('utf8').slice(0, 500_000) };
  return { kind: 'none', name, note: 'No preview for this kind of file.' };
}
