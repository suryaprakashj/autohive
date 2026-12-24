// Types shared by the engine (main process) and the screens (renderer).

export type Model = 'opus' | 'sonnet' | 'haiku';
export type Mode = 'manual' | 'semi' | 'full';

/** What a bee may use. The engine turns these into Claude Code tool rules for each project. */
export type ToolKey = 'read' | 'search' | 'edit' | 'build' | 'gitRead';
export const TOOL_LABELS: Record<ToolKey, string> = {
  read: 'Read code',
  search: 'Search code',
  edit: 'Edit code',
  build: 'Build and test',
  gitRead: 'Git history (read only)'
};

/** How a bee tells the Queen it finished. */
export type BeeOutcome = 'done' | 'changes' | 'question' | 'too_large' | 'failed';

export interface Bee {
  id: string;
  name: string;
  role: string;
  instructions: string;
  model: Model;
  tools: ToolKey[];
  maxRetries: number;
  timeoutMin: number;
  /** Stop and ask the beekeeper to approve after this bee (in Manual and Semi-auto). */
  gate: boolean;
  enabled: boolean;
  order: number;
  /** Outcomes this bee may report besides done/failed. */
  outcomes: BeeOutcome[];
  /** Which tasks it joins: every task, only bugs, or only new requirements and changes. */
  when?: 'all' | 'bugs' | 'requirements';
  /** Never joins the normal line: works only when you give it a task yourself. */
  pickOnly?: boolean;
  /** A step of the Lead bee (Understand, Investigate, Plan, Code, Build and test). */
  step?: string;
  /** Steps that share one Claude Code conversation (the Lead bee's steps: "lead"). */
  session?: string;
  /** The bee whose instructions a Lead step uses (triage, investigator, planner, coder, tester). */
  from?: string;
  /** The Lead bee's own instructions, given once at the start of its conversation. */
  leadIntro?: string;
}

/** What a bee is called in the story and the log: "Lead bee (plan)" or "Coder bee". */
export const beeLabel = (b: Pick<Bee, 'name' | 'step'>) => (b.step ? `${b.name} bee (${b.step.toLowerCase()})` : `${b.name} bee`);

export interface ProjectNote {
  id: string;
  text: string;
  at: string;
  /** The task it was learned in. */
  cellId?: string;
}

/** A saved starting point for a new cell. */
export interface TaskTemplate {
  id: string;
  name: string;
  kind: 'auto' | 'bug' | 'req';
  /** One bee alone, or empty for all the bees. */
  beeId?: string;
  /** The bees you chose (several), in order. */
  beeIds?: string[];
  title: string;
  description: string;
}

export interface HealthItem {
  key: string;
  label: string;
  ok: boolean | null;
  detail: string;
}

/** A rule every bee it applies to must follow. Built-in rules come from AutoHive and cannot be changed. */
export interface Rule {
  id: string;
  text: string;
  /** Which projects: all, only TFVC or only Git projects, or the ones listed. */
  scope: 'all' | 'tfvc' | 'git' | 'projects';
  projectIds: string[];
  /** Which bees; empty means all bees. */
  beeIds: string[];
  enabled: boolean;
  builtIn?: boolean;
  /** Projects where this rule is switched off (it still applies elsewhere). */
  offFor?: string[];
  /** From an imported backup: projects not on this PC yet, by name. Linked when a project with that name is added. */
  pendingProjects?: string[];
}

/** One message in a task's conversation with the bees (questions, investigation rounds, your replies). */
export interface ThreadMessage {
  id: string;
  at: string;
  from: 'bee' | 'you';
  bee?: string;
  text: string;
  /** Attachment files you added with this message. */
  files?: string[];
  /** A reading bee was asked for a change it cannot make: offer "Send to the Coder". */
  toCoder?: boolean;
  /** Your earlier wordings of this message (Edit and resend keeps them readable). */
  earlier?: { text: string; at: string }[];
  /** How your message reached the bee: a chat while the task waited, an answer to a question, or a note for its next turn. */
  via?: 'chat' | 'answer' | 'note';
  /** The step the task was at when you sent it, and what it was waiting for (to send it again after an edit). */
  stage?: number;
  wait?: Cell['chat'];
  /** Where its text went in the task's notes for the bees, so an edit replaces it there too. */
  noteAt?: number;
}

/** A question you asked about a task (Ask about this task, or Why? on a change), and the bee's answer. */
export interface AskEntry {
  id: string;
  at: string;
  q: string;
  a?: string;
  bee: string;
  /** Why? on a change: the file and line it is about. */
  about?: { file: string; line?: number };
  status: 'asking' | 'done' | 'failed';
  /** The bee's conversation was gone, so it answered from the task's saved answers and changes. */
  fromSaved?: boolean;
  costUsd?: number;
}

/** Errors AutoHive found in a log, grouped (found on this PC, without Claude). */
export interface LogErrorGroup {
  type: string;
  place: string;
  count: number;
  first: string;
  last: string;
  line: number;
  sample: string;
  near?: boolean;
}
export interface LogScan {
  summary: string;
  lines: number;
  groups: LogErrorGroup[];
  recognised: boolean;
}

/** One setting that differs between two configs. Secrets show only as "different". */
export interface ConfigDiffRow {
  key: string;
  kind: 'changed' | 'missing' | 'extra';
  a: string | null;
  b: string | null;
  secret: boolean;
}
export interface ConfigCompare {
  /** e.g. "UAT" vs "DEV". */
  a: string;
  b: string;
  fileA: string;
  fileB: string;
  rows: ConfigDiffRow[];
  /** The attached file only changes some settings (a config transform). */
  partial?: boolean;
}

/** A config change only the team that runs UAT/PROD can make: shown to you, never sent or applied. */
export interface ConfigRequest {
  title: string;
  environment: string;
  setting: string;
  current: string;
  suggested: string;
  why: string;
  undo: string;
  email: { subject: string; body: string };
}

/** What a backup file holds, for the import window. */
export interface SetupPreview {
  file: string;
  madeAt: string;
  version: string;
  bees: { id: string; name: string; exists: boolean }[];
  rules: { id: string; text: string; exists: boolean; projects: string[]; missingProjects: string[] }[];
  builtIn: { id: string; text: string; change: 'edited' | 'deleted' | 'off' }[];
  templates: { id: string; name: string; exists: boolean }[];
  words: number;
  settings: string[];
}
export type ImportChoice = 'replace' | 'add' | 'skip';
export interface ImportChoices {
  bees: ImportChoice;
  rules: ImportChoice;
  templates: ImportChoice;
  settings: 'replace' | 'skip';
}

/** One line of Test my setup. */
export interface SetupTestItem {
  key: string;
  label: string;
  ok: boolean | null;
  detail: string;
  /** Asks you: "Did you see it?" */
  ask?: string;
}

/** The one thing to do about a stop, shown as a button next to its one-line reason. */
export type StopAction = 'continue' | 'retry' | 'allowMore' | 'checkout' | 'installGit' | 'settings' | 'takeOver';

/** Something you decided, kept with the bee step it belongs to. */
export interface Decision {
  at: string;
  runId?: string;
  bee: string;
  kind: 'approved' | 'option' | 'answer' | 'changes' | 'hint' | 'no-code' | 'fix';
  text: string;
}

/** Another project a bee may read (never change): one of your AutoHive projects, or any folder. */
export interface ConnectedProject {
  /** An AutoHive project, when it is one. */
  projectId?: string;
  name: string;
  /** Its folder (for an AutoHive project, filled in from the project). */
  path: string;
  /** How this project uses it. */
  how: 'api' | 'database' | 'library' | 'other';
}

/** A bee asked to read a project it cannot see. You allow it (for this task or always) or not. */
export interface AccessRequest {
  id: string;
  at: string;
  bee: string;
  /** What the bee calls it, e.g. "TaskTrack.Api". */
  name: string;
  why: string;
  /** Folders that may be it, best first: your projects, TFVC workspace folders, Git folders. */
  candidates: { name: string; path: string; projectId?: string; from: string }[];
}

/** How deep a bug is looked into: Triage/the Investigator decides (auto), or you say. */
export type Depth = 'auto' | 'quick' | 'full';
export type BugLevel = 'simple' | 'medium' | 'complex';

/** A check an investigating bee asks you to run (a query, an API call, a log search...). */
export interface InvestigationCheck {
  id: string;
  title: string;
  /** Where: dev (you run it in DEV), uat-info (logs, config or a URL from UAT/PROD that you send), logs (DEV logs), code, api. */
  env: string;
  kind: 'sql' | 'api' | 'log' | 'step';
  body: string;
  proves: string;
  readOnly: boolean;
}

/** A change only the DB team may make (the PAL database): the script, how to undo it, and an email draft. Never sent by AutoHive. */
export interface DbRequest {
  title: string;
  why: string;
  script: string;
  rollback: string;
  email: { subject: string; body: string };
}

export interface ProjectProfile {
  kinds: string[];
  build: string[];
  test: string[];
  lint: string[];
  /** Tools the commands need, e.g. ["dotnet", "npm"]. */
  needs: string[];
}

export interface NewCellOptions {
  /** Only these bees (e.g. one bee alone). */
  beeIds?: string[];
  isBug?: boolean | null;
  syncBefore?: boolean;
  /** Bugs: let the bees decide how deep to look, or quick fix / full investigation. */
  depth?: Depth;
  /** Logs: the time the problem happened ("10:40"), so the errors near it come first. */
  logTime?: string;
}

/** A bee step as the story shows it when you open it. */
export interface StepDetail {
  runId: string;
  beeId: string;
  beeName: string;
  startedAt: string;
  endedAt?: string;
  outcome?: string;
  summary?: string;
  costUsd: number;
  /** The bee's whole answer (Markdown), capped for very long ones. */
  output: string;
  decisions: Decision[];
  /** Your replies in the conversation after this step. */
  replies: ThreadMessage[];
  /** The rules this bee was given. */
  rules: string[];
  /** Set aside by an edit or a redo. */
  dropped?: boolean;
}

/** What a file preview needs: a picture or PDF as a data URL, or text. */
export interface FilePreview {
  kind: 'image' | 'pdf' | 'markdown' | 'text' | 'none';
  name: string;
  dataUrl?: string;
  text?: string;
  note?: string;
}

export interface FolderInfo {
  vcs: Vcs;
  profile: ProjectProfile;
  branch: string;
  warning: string | null;
  /** TFVC: how it was recognised, and the workspace's collection address when Visual Studio's list has it. */
  tfvc?: { how: string; collection?: string; workspace?: string; server?: boolean };
}

/** git: a Git repository. tfvc: a TFVC (pure TFS) workspace folder. folder: any other folder. */
export type Vcs = 'git' | 'tfvc' | 'folder';
/** direct: bees change files in the project folder itself. separate: bees work in their own copy (Git: branch + pull request). */
export type WorkMode = 'direct' | 'separate';
/** How work items reach the bees. */
export type PickUpMode = 'manual' | 'assigned' | 'tag' | 'query';

export interface Project {
  id: string;
  name: string;
  /** The project folder: a Git repository or a TFVC workspace folder. */
  repoPath: string;
  vcs: Vcs;
  workMode: WorkMode;
  /** Git, separate mode: the branch the bees start from and their pull request goes back into. */
  defaultBranch: string;
  /** Git, direct mode: the branch the project folder must be on for the bees to start. Empty: any branch. */
  workBranch: string;
  /** Get the latest from the server before each new task starts. */
  syncBeforeTask: boolean;
  /** Direct mode: while one task changes the folder, the next one's reading bees (Triage, Planner) already run. */
  planAhead: boolean;
  /** TFVC server workspace (files are read-only until checked out): AutoHive checks out the files the bees edit. */
  tfvcServer?: boolean;
  /** What the bees have learned about this project in earlier tasks, saved with your approval. */
  notes?: ProjectNote[];
  /** Other projects this one calls (an API, a database, a library): the bees may read them, never change them. */
  connected?: ConnectedProject[];
  /** Treat the folder as a TFVC workspace even when AutoHive cannot detect it (Get Latest with tf.exe). */
  tfvcManual?: boolean;
  lastSync?: { at: string; ok: boolean; message: string };
  /** Collection address (Azure DevOps Server) or organisation address (cloud). Empty: the connected address. */
  azureCollection: string;
  azureProject: string;
  azureRepo: string;
  azureRepoId: string;
  pickUpMode: PickUpMode;
  tag: string;
  queryId: string;
  queryName: string;
  pickUpTypes: string[];
  /** The bees new tasks start with (New cell, From Boards, automatic pick-up). Empty: all the bees. */
  defaultBees?: string[];
  /** Check-in comment format: {id} {title} {summary} {files}. Empty: AutoHive's default. */
  checkinFormat?: string;
  protectedPaths: string[];
  profile: ProjectProfile;
  enabled: boolean;
}

export type CellStatus =
  | 'queued'
  | 'running'
  | 'approval'
  | 'question'
  | 'escalated'
  | 'honey'
  | 'merged'
  | 'handed'
  | 'cancelled';

export interface Cell {
  id: string;
  projectId: string;
  workItemId: number | null;
  title: string;
  description: string;
  kind: string;
  status: CellStatus;
  stageIndex: number;
  retries: number;
  reviewRounds: number;
  branch: string;
  worktree: string;
  /** Where the bees work for this task, fixed when it starts. */
  workMode?: WorkMode;
  /** Snapshot (direct mode) or base commit (separate mode) the changes are compared with. */
  baseRef?: string;
  /** Direct mode: snapshot taken when the task closed, so it keeps showing only its own changes. */
  endRef?: string;
  /** What the Queen is waiting for in approval status. rootcause: the investigation is done; fix it, or finish without code. */
  approvalKind?: 'stage' | 'push' | 'rootcause' | 'quickfix';
  /** Bugs: how deep to look (your choice) and how hard the bees found it, with their reason. */
  depth?: Depth;
  level?: BugLevel;
  levelWhy?: string;
  /** The Investigator gave a clear fix: the Planner is skipped and the Coder makes that fix. */
  fixReady?: boolean;
  /** Requests from a bee to read another project, waiting for your answer. */
  pendingAccess?: AccessRequest[];
  /** Other folders the bees may read for this task only (allowed by you). */
  access?: { name: string; path: string }[];
  /** Other projects the bees read in this task, and which files. */
  otherReads?: { name: string; files: string[] }[];
  /** Each bee keeps one Claude Code conversation per task, so it remembers what it read and what you said. */
  sessions?: Record<string, { id: string; thread: number; notes: number; step?: string; open?: boolean }>;
  /** Read-only files in the plan were checked for once, before the first edit. */
  roWarned?: boolean;
  /** How the bees work on this task, fixed when it is created: the Lead bee, or separate bees. */
  beeMode?: 'lead' | 'separate';
  /** Why the task stopped, in one line, and the one thing to do. The full explanation is in note. */
  stop?: { why: string; action?: StopAction; files?: string[] };
  /** The bees' work broke off (AutoHive closed, or the PC slept): Continue carries on the same conversation. */
  interrupted?: 'closed' | 'slept';
  /** You pressed Stop: when the bee has stopped, the task waits for you. */
  stopAsked?: boolean;
  /** When the task started waiting for you; time waited per step (ms), by the step's bee id. */
  waitingSince?: string;
  waitingStep?: string;
  waitMs?: Record<string, number>;
  /** You wrote in the chat while the task was waiting: the last bee answers, then the task waits as before. */
  chat?: { status: CellStatus; approvalKind?: Cell['approvalKind']; note?: string; question?: string; beeId: string };
  /** Only these bees work on this task, in this order (your pick, plus any you gave it to later). Empty: the normal line. */
  beeIds?: string[];
  /** Questions you asked about the task and its changes, with the bees' answers. */
  asks?: AskEntry[];
  /** After you redid a step with a note: offer to keep the note as a rule. */
  ruleOffer?: { text: string; beeId: string; beeName: string };
  /** Logs: the time the problem happened, from New cell. */
  logTime?: string;
  /** Another task this one carries on from (Give to another bee on a finished task). */
  followOf?: string;
  /** Postponed (Later…): until when (none: until you bring it back), why, and when it was set. */
  later?: { until?: string; note?: string; at: string };
  /** Later… asked while a bee worked, "let it finish this step first": applied when the step ends. */
  laterAfterStep?: { until?: string; note?: string; at: string };
  /** Removed from the hive (any stage): where it was, so Restore puts it back. */
  removedFrom?: { status: CellStatus; approvalKind?: Cell['approvalKind']; note?: string; question?: string; at: string };
  /** A finished task taken off the Hive page (it stays in History). */
  hidden?: boolean;
  /** Delete for good, pending for a few seconds so it can be undone. */
  deleteAt?: string;
  deleteBranch?: boolean;
  /** You answered, approved or wrote and the bees are working on it (for the Inbox's "Bees working on your reply"). */
  withBees?: string;
  /** A bug (true), a new requirement or change (false), or not decided yet (Triage decides). */
  isBug?: boolean | null;
  /** Sync before this task starts; when unset, the project's setting decides. */
  syncBefore?: boolean;
  /** The conversation between you and the bees for this task. */
  thread?: ThreadMessage[];
  /** Limits you gave for this task only ("don't lock the users table"). */
  limits?: string[];
  /** Your decisions, kept with the bee steps. */
  decisions?: Decision[];
  /** The summary for the team (Markdown), made once when first downloaded. */
  report?: string;
  /** Facts about the project the bees noticed, waiting for you to save them to the project's notes (or not). */
  learned?: string[];
  /** Earlier tasks that touched the same code (ids, best first). */
  related?: string[];
  /** Usage allowed for this task before it stops and asks (raised each time you allow more). */
  costCap?: number;
  /** The shelvesets made for this task (TFVC). */
  shelvesets?: { name: string; at: string }[];
  question?: string;
  /** Answers and notes from the beekeeper, given to the next bee run. */
  humanNotes: string[];
  /** Files for the bees: screenshots, PDFs, documents. Kept in the task's attachments folder. */
  attachments?: Attachment[];
  /** Must-fix items from the Reviewer bee, for the Coder's next round. */
  reviewNotes?: string;
  /** The beekeeper approved pushing the branch (only asked in Manual or when the push gate is on). */
  pushApproved?: boolean;
  note?: string;
  /** Comments the developer chose to post on the work item (AutoHive never posts on its own). */
  comments?: { at: string; text: string }[];
  /** Direct mode, after Get latest: files where the team and the bees changed the same lines. */
  conflicts?: Conflict[];
  /** The three versions behind the conflicts: before the team's changes, the team's (after Get latest), the bees'. */
  mergeRefs?: { base: string; team: string; bees: string };
  /** Direct mode: the folder as AutoHive last looked at it; edits made after it are someone else's until a bee runs. */
  lastRef?: string;
  /** Direct mode: the files the bees changed. Everything else that changes in the folder is yours or your team's. */
  beeFiles?: string[];
  /** Snapshot of the bees' changes while Get latest runs; set only during it (and after a crash in it). */
  syncing?: string;
  activity?: string;
  prUrl?: string;
  prId?: number;
  costUsd: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface Run {
  id: string;
  cellId: string;
  beeId: string;
  beeName: string;
  startedAt: string;
  endedAt?: string;
  outcome?: BeeOutcome | 'timeout' | 'stopped';
  summary?: string;
  costUsd: number;
  logFile: string;
  outputFile?: string;
  /** A reply in the chat: the step's own answer (root cause, plan) is unchanged. */
  chat?: boolean;
  /** The run broke because the PC slept or AutoHive closed (not the bee's fault). */
  interrupted?: boolean;
  /** The task's step when it ran. */
  stage?: number;
  /** The folder (snapshot or commit) just before it ran, to undo what it changed. */
  beforeRef?: string;
  /** Its conversation, and a copy of it from just before this run (to go back to after an edit or a redo). */
  sessionKey?: string;
  sessionCopy?: string;
  /** Where the conversation was when this run started (what it had seen), and the task's notes and messages then. */
  sessionSince?: { thread: number; notes: number; step?: string };
  notesAt?: number;
  threadAt?: number;
  /** Set aside by an edit or a redo: kept to read, no longer part of the task. */
  dropped?: boolean;
  /** A question you asked about the task (read-only). */
  ask?: boolean;
  /** A chat reply that gave a new version of the step's answer (it replaced it). */
  updated?: boolean;
  /** "Use this version": a copy of an earlier answer you went back to (the run it came from). */
  restoredFrom?: string;
}

export interface HiveEvent {
  id: number;
  cellId: string | null;
  at: string;
  text: string;
}

export interface Config {
  mode: Mode;
  gates: { plan: boolean; push: boolean };
  maxPerDay: number;
  maxParallel: number;
  maxCostPerDayUsd: number | null;
  hours: 'any' | 'night' | 'office';
  pollMinutes: number;
  paused: boolean;
  azureOrg: string;
  azureAuth: 'git' | 'pat' | 'windows';
  /** Personal access token, encrypted with Windows DPAPI (Electron safeStorage). */
  azurePatEnc: string;
  claudePath: string;
  /** Your own rules for the bees. */
  rules: Rule[];
  /** Stop and ask when one task has used this much (USD). Empty: no limit per task. */
  maxCostPerTaskUsd: number | null;
  /** Windows notifications when a task needs you. */
  notify: boolean;
  /** Ask before a bee reads another project, even one of your AutoHive projects. */
  askBeforeOtherProject: boolean;
  templates: TaskTemplate[];
  /** Default bees AutoHive has already added once (so a bee you delete does not come back). */
  seenBees: string[];
  /** How the bees work: the Lead bee does the task in one conversation, or separate bees hand over. */
  beeMode: 'lead' | 'separate';
  /** Your changes to built-in rules: new wording, deleted. */
  builtInRules: Record<string, { text?: string; deleted?: boolean; offFor?: string[] }>;
  /** Spelling help in text boxes. */
  typing: { underline: boolean; autocorrect: boolean; words: string[] };
  /** One notification when you start work: what happened since you last looked (Semi/Full auto). */
  morningSummary: boolean;
  /** Git to use when it is not on the PATH (a portable Git, for example). Empty: find it. */
  gitPath: string;
  /** When you last looked at AutoHive (for the morning summary). */
  lastSeenAt?: string;
  /** The version whose What's new card you have seen. */
  whatsNewSeen?: string;
  /** The version that last opened this data folder (a backup is made before an upgrade). */
  lastVersion?: string;
  /** The last Test my setup, for About → Details. */
  setupTest?: { at: string; items: SetupTestItem[] };
}

export const DEFAULT_CONFIG: Config = {
  mode: 'manual',
  gates: { plan: true, push: false },
  maxPerDay: 10,
  maxParallel: 2,
  maxCostPerDayUsd: null,
  hours: 'any',
  pollMinutes: 5,
  paused: true,
  azureOrg: '',
  azureAuth: 'git',
  azurePatEnc: '',
  claudePath: '',
  rules: [],
  seenBees: [],
  maxCostPerTaskUsd: 3,
  notify: true,
  askBeforeOtherProject: false,
  beeMode: 'lead',
  builtInRules: {},
  typing: { underline: true, autocorrect: true, words: [] },
  morningSummary: true,
  gitPath: '',
  templates: [
    { id: 't-sqltimeout', name: 'SQL timeout investigation', kind: 'bug', title: '', description: 'Where it happens (UAT / production / DEV):\nWhen (time of day, how often):\nThe error message and log lines:\nWhat we already checked:' },
    { id: 't-review', name: 'Review my pending changes', kind: 'auto', beeId: 'reviewer', title: 'Review my pending changes', description: 'Review the changes in my folder like a strict senior developer. Point out bugs, risks and missing tests, with file and line.' },
    { id: 't-export', name: 'Excel/PDF export bug', kind: 'bug', title: '', description: 'Screen and export (Excel / PDF):\nWhat is wrong in the file:\nSteps to reproduce:\nExpected result:' }
  ]
};

export interface AppSettings {
  dataDir: string | null;
  rememberIn: 'profile' | 'portable';
}

/** Fill in fields that projects saved by older versions do not have. */
export function normalizeProject(p: Partial<Project> & { id: string }): Project {
  const vcs = p.vcs ?? 'git';
  return {
    name: '', repoPath: '', defaultBranch: '', workBranch: '', azureCollection: '', azureProject: '', azureRepo: '', azureRepoId: '',
    tag: 'autohive', queryId: '', queryName: '', syncBeforeTask: true, planAhead: true, pickUpTypes: [], protectedPaths: [], enabled: true,
    profile: { kinds: [], build: [], test: [], lint: [], needs: [] },
    ...p,
    vcs,
    workMode: p.workMode ?? (vcs === 'git' ? 'separate' : 'direct'),
    // Projects from 0.1.x picked up tagged work items.
    pickUpMode: p.pickUpMode ?? (p.tag ? 'tag' : 'manual')
  } as Project;
}

export interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface Attachment {
  /** The name it had when added. */
  name: string;
  /** Its file name in the task's attachments folder. */
  file: string;
  size: number;
  kind: 'image' | 'pdf' | 'office' | 'text' | 'other';
  from: 'you' | 'work item';
  at: string;
  /** Word documents: a .txt copy of the text, which the bees can read. */
  textFile?: string;
  /** Logs: the errors AutoHive found in it (errors-<name>.md beside it). */
  errors?: { file: string; summary: string; count: number };
  /** Configs: which environment it is from (QA, UAT, Pre-prod, PROD, Other), and how it differs from DEV. */
  env?: string;
  config?: { summary: string; against?: string };
}

export interface ChangeSummary {
  files: FileChange[];
  /** Undo is possible only while the task is open and no bee is working on it. */
  canUndo: boolean;
  /** Why undo is off, or what the comparison shows. */
  note: string | null;
}

/** both: the team and the bees changed the same lines. deletedByTeam / deletedByBees: one side deleted a file the other changed. binary: both changed a binary file. */
export type ConflictKind = 'both' | 'deletedByTeam' | 'deletedByBees' | 'binary';
export interface Conflict {
  path: string;
  kind: ConflictKind;
}
/** ask: let me choose. team / bees: resolve every conflict with that side automatically. */
export type MergePolicy = 'ask' | 'team' | 'bees';
export type MergeSegment = { kind: 'same'; text: string } | { kind: 'conflict'; team: string; bees: string };
export type MergeChoice = 'team' | 'bees' | 'both';
export interface ConflictDetail {
  path: string;
  kind: ConflictKind;
  /** both: the file cut into agreed parts and conflicting blocks. */
  segments: MergeSegment[];
  /** Whole files, for the deleted and binary kinds (null: deleted on that side). */
  team: string | null;
  bees: string | null;
  tooLarge: boolean;
}
export type ConflictPick = { side: 'team' | 'bees' } | { choices: MergeChoice[] };
export interface SyncInfo {
  /** The task that has changes in this folder, if any. */
  openTask: { id: string; title: string; files: number; conflicts: number } | null;
  /** A bee is working in the folder right now. */
  busy: string | null;
}

export interface FileDiff {
  path: string;
  before: string;
  after: string;
  binary: boolean;
  tooLarge: boolean;
}

export interface WorkItemSummary {
  id: number;
  title: string;
  type: string;
  state: string;
  inHive: boolean;
}

export interface StorageItem {
  key: 'finished' | 'logs' | 'backups' | 'worktrees' | 'snapshots' | 'database';
  label: string;
  bytes: number;
  count: number;
  detail: string;
}

export interface CleanupOptions {
  /** Finished tasks (done, taken over, removed) older than this many days; null leaves them. */
  finishedOlderThanDays: number | null;
  /** Also remove those tasks from History, not only their files. */
  removeFromHistory: boolean;
  /** Bee run logs of finished tasks. */
  logs: boolean;
  /** Keep only this many daily backups; null leaves them. */
  keepBackups: number | null;
  /** Work folders that no open task uses. */
  leftoverWorktrees: boolean;
  /** Snapshot history of projects with no open task. */
  snapshots: boolean;
  /** Compact the database file. */
  compact: boolean;
}

export interface ToolCheck {
  name: string;
  ok: boolean;
  version: string;
  hint?: string;
}

export interface FolderCheck {
  path: string;
  exists: boolean;
  writable: boolean;
  empty: boolean;
  hasHive: boolean;
  freeBytes: number | null;
  risky: string | null;
  problems: string[];
}

export interface MoveProgress {
  step: 'check' | 'pause' | 'copy' | 'verify' | 'worktrees' | 'switch' | 'cleanup' | 'resume' | 'done' | 'failed';
  done: number;
  total: number;
  message: string;
}

export interface PlanOption {
  name: string;
  summary: string;
  pros: string[];
  cons: string[];
  risk: string;
  effort: string;
  score: number | null;
  recommended: boolean;
}

/** Quick picks for Choose bees (bee ids in order). */
export const BEE_PRESETS: { key: string; label: string; ids: string[] }[] = [
  { key: 'plan', label: 'Plan only', ids: ['planner'] },
  { key: 'plan-code', label: 'Plan then code', ids: ['planner', 'coder'] },
  { key: 'code-test', label: 'Code then test', ids: ['coder', 'tester'] },
  { key: 'code-test-review', label: 'Code, test and review', ids: ['coder', 'tester', 'reviewer'] }
];

export interface HiveState {
  settings: AppSettings;
  needsSetup: boolean;
  dataDirSize: number;
  config: Config;
  projects: Project[];
  bees: Bee[];
  cells: Cell[];
  runs: Run[];
  events: HiveEvent[];
  stats: { startedToday: number; costToday: number; running: number };
  version: string;
  /** The Git AutoHive uses; ok false: Git is missing and new tasks wait. */
  git: { ok: boolean; path: string; version: string };
  /** Problems the last Health check found (a red dot on Settings). */
  healthProblems: number;
}

/** What the About page shows, and Copy details copies. */
export interface AboutInfo {
  version: string;
  builtOn: string;
  claude: string;
  git: string;
  tf: string;
  electron: string;
  chromium: string;
  node: string;
  windows: string;
  dataFolder: string;
  logFolder: string;
}

/** Everything the screens can ask the engine to do. */
export interface HiveApi {
  getState(): Promise<HiveState>;
  // setup and data folder
  chooseFolder(title: string): Promise<string | null>;
  checkFolder(path: string, forUse?: boolean): Promise<FolderCheck>;
  setupDataFolder(path: string, rememberIn: AppSettings['rememberIn']): Promise<void>;
  moveDataFolder(to: string, mode: 'move' | 'use' | 'fresh', keepOld: boolean): Promise<void>;
  setRememberIn(where: AppSettings['rememberIn']): Promise<void>;
  checkTools(names?: string[]): Promise<ToolCheck[]>;
  testClaude(): Promise<{ ok: boolean; message: string }>;
  // Azure DevOps
  azureConnect(org: string, auth: Config['azureAuth'], pat?: string): Promise<{ ok: boolean; message: string; collections: string[] }>;
  /** Collection addresses on the connected server (one entry, the organisation, on the cloud). */
  azureCollections(): Promise<string[]>;
  azureProjects(collection: string): Promise<string[]>;
  azureRepos(collection: string, project: string): Promise<{ id: string; name: string; defaultBranch: string }[]>;
  // projects
  /** Look at a folder: Git or TFVC, how to build and test it, and any warning. */
  inspectFolder(path: string): Promise<FolderInfo>;
  /** Git branches of a folder: the one checked out, local ones, and ones on the server. */
  listBranches(path: string): Promise<{ current: string; local: string[]; remote: string[] }>;
  saveProject(p: Project): Promise<void>;
  /** Get the latest from the server now (Get Latest / pull / fetch). */
  syncProject(id: string, policy?: MergePolicy): Promise<{ ok: boolean; message: string; conflicts?: number; cellId?: string }>;
  syncInfo(id: string): Promise<SyncInfo>;
  conflictDetail(cellId: string, path: string): Promise<ConflictDetail>;
  resolveConflict(cellId: string, path: string, pick: ConflictPick): Promise<void>;
  removeProject(id: string): Promise<void>;
  // bees
  saveBee(b: Bee): Promise<void>;
  deleteBee(id: string): Promise<void>;
  exportBee(id: string): Promise<string | null>;
  // work items
  myWorkItems(projectId: string): Promise<WorkItemSummary[]>;
  sendWorkItems(projectId: string, ids: number[], opts?: NewCellOptions): Promise<number>;
  fetchWorkItem(projectId: string, id: number): Promise<{ title: string; description: string; type: string }>;
  savedQueries(projectId: string): Promise<{ id: string; name: string }[]>;
  // cells
  /** Add a task; returns its id. With a work item, its attachments and pictures come along. */
  newCell(projectId: string, title: string, description: string, workItemId: number | null, opts?: NewCellOptions): Promise<string>;
  finishNoCode(cellId: string, note?: string): Promise<void>;
  setLimits(cellId: string, limits: string[]): Promise<void>;
  cellSteps(cellId: string): Promise<StepDetail[]>;
  rulesFor(projectId: string | null): Promise<Rule[]>;
  saveLearned(cellId: string, keep: string[]): Promise<void>;
  /** A clearer wording for a rule (a quick Claude model rewrites it). */
  improveRule(text: string): Promise<{ ok: boolean; text: string; note: string }>;
  /** Write to the bees at any time, like a chat. */
  chat(cellId: string, text: string, files?: string[]): Promise<void>;
  /** "This is simple, just fix it" (quick) or "Investigate fully" (full). */
  setDepth(cellId: string, depth: Depth): Promise<void>;
  /** Answer a bee's request to read another project. */
  grantAccess(cellId: string, requestId: string, answer: 'task' | 'always' | 'deny', path?: string, name?: string): Promise<void>;
  /** Send a change you asked a reading bee for to the Coder (or the Lead's Code step). */
  sendToCoder(cellId: string, text: string): Promise<void>;
  /** Check out the read-only files a task stopped on (tf checkout), then carry on. */
  checkoutAndRetry(cellId: string): Promise<{ ok: boolean; message: string }>;
  /** Which editors are on this PC (for Open in Visual Studio / VS Code). */
  editors(): Promise<{ vs: boolean; code: boolean }>;
  /** Open a changed file at a line: Visual Studio, VS Code, or its usual program. */
  openInEditor(cellId: string, file: string, line: number | undefined, which: 'vs' | 'code' | 'default'): Promise<string>;
  /** Version and details for the About page. */
  about(): Promise<AboutInfo>;
  /** Look for Git again (after installing it, or changing Settings → Git command). */
  checkGit(): Promise<{ ok: boolean; path: string; version: string }>;
  /** The project's CLAUDE.md (Claude Code reads it by itself), if there is one. */
  projectInstructions(projectId: string): Promise<{ file: string; text: string } | null>;
  /** Folders that may be another project: your projects, TFVC workspace folders, Git folders. */
  findProjectFolders(name: string): Promise<AccessRequest['candidates']>;
  /** Give the task to another bee next (an open task carries on; a finished one carries on as a follow-up task). Returns the task's id. */
  giveTo(cellId: string, beeId: string, note: string): Promise<string>;
  /** Edit a message you sent and send it again: the bee's replies after it are removed and their file changes undone. */
  editMessage(cellId: string, messageId: string, text: string): Promise<void>;
  /** What an edit would remove, for the confirm line. */
  editImpact(cellId: string, messageId: string): Promise<{ replies: number; files: number; running: boolean; ok: boolean; why?: string }>;
  /** Run a step again with your note; later steps and their changes are set aside. */
  redoStep(cellId: string, beeId: string, note: string): Promise<void>;
  redoImpact(cellId: string, beeId: string): Promise<{ steps: string[]; files: number; ok: boolean; why?: string }>;
  dismissRuleOffer(cellId: string): Promise<void>;
  /** Ask about a task or one of its changes (read-only; the bee answers from its own conversation). */
  askAbout(cellId: string, question: string, about?: { file: string; line?: number; hunk?: string }): Promise<void>;
  /** A check-in comment for the task's changes (made on this PC, no Claude). */
  checkinComment(cellId: string): Promise<string>;
  /** A stand-up note from your tasks (made on this PC, no Claude). */
  standup(): Promise<string>;
  /** The errors AutoHive found in an attached log. */
  logErrors(cellId: string, file: string): Promise<LogScan>;
  /** The config differences for a task's attached configs; env sets which environment a config is from. */
  configCompare(cellId: string): Promise<ConfigCompare[]>;
  setAttachmentEnv(cellId: string, file: string, env: string): Promise<void>;
  /** Open an attachment at a line (VS Code when it is installed, else its usual program). */
  openAttachmentAt(cellId: string, file: string, line: number): Promise<void>;
  /** Copy text with formatting (for pasting into a work item). */
  copyRich(html: string, text: string): Promise<void>;
  /** Back up bees, rules, templates and settings to a file; read and import one. */
  exportSetup(): Promise<string | null>;
  previewImport(): Promise<SetupPreview | null>;
  importSetup(file: string, choices: ImportChoices): Promise<string>;
  /** Remove from the hive (any stage; a working bee is stopped), Restore, Delete for good (undo within 10 seconds). */
  removeCell(cellId: string): Promise<void>;
  restoreCell(cellId: string): Promise<void>;
  deleteCell(cellId: string, alsoBranch?: boolean): Promise<void>;
  undoDelete(cellId: string): Promise<void>;
  /** Postpone (until: ISO time, or none for "until I bring it back"); finishStep: let a working bee finish its step first. */
  postpone(cellId: string, until: string | null, note: string, finishStep?: boolean): Promise<void>;
  bringBack(cellId: string): Promise<void>;
  /** Go back to an earlier version of the step's answer (after a chat reply replaced it). */
  useVersion(cellId: string, runId: string): Promise<void>;
  /** Stop the working bee; the task then waits for you (it keeps its conversation, no try is used). */
  stopTask(cellId: string): Promise<void>;
  /** A bee's UI sketch as a file (for Open in browser), or saved as a picture. */
  openMockup(cellId: string, runId: string, index: number): Promise<void>;
  /** The address the window shows a sketch from (sandboxed, no network). */
  mockupUrl(cellId: string, runId: string, index: number): Promise<string>;
  saveMockupImage(cellId: string, runId: string, index: number): Promise<string | null>;
  /** Test my setup, one item at a time; answer the "Did you see it?" ones. */
  testSetup(key: string): Promise<SetupTestItem>;
  saveSetupTest(items: SetupTestItem[]): Promise<void>;
  saveProjectNotes(projectId: string, notes: ProjectNote[]): Promise<void>;
  healthCheck(full: boolean): Promise<HealthItem[]>;
  searchHistory(q: string): Promise<string[]>;
  relatedTasks(cellId: string): Promise<{ id: string; title: string; why: string }[]>;
  shelve(cellId: string, name: string, comment: string): Promise<string>;
  allowMoreCost(cellId: string): Promise<void>;
  attachmentPreview(cellId: string, file: string): Promise<FilePreview>;
  previewFile(name: string, data: Uint8Array): Promise<FilePreview>;
  taskReport(cellId: string, regenerate?: boolean): Promise<string>;
  downloadReport(cellId: string, includeCost: boolean): Promise<string | null>;
  openMailDraft(subject: string, body: string): Promise<void>;
  addAttachments(cellId: string, files: { name: string; data: Uint8Array }[]): Promise<void>;
  removeAttachment(cellId: string, file: string): Promise<void>;
  openAttachment(cellId: string, file: string): Promise<void>;
  pickUpNow(): Promise<number>;
  approve(cellId: string, note?: string, choice?: string): Promise<void>;
  answer(cellId: string, text: string, files?: string[]): Promise<void>;
  requestChanges(cellId: string, text: string): Promise<void>;
  retry(cellId: string, hint: string): Promise<void>;
  takeOver(cellId: string): Promise<void>;
  markMerged(cellId: string): Promise<void>;
  cancel(cellId: string): Promise<void>;
  readOutput(cellId: string, name: string): Promise<string>;
  /** Post a comment on the cell's work item, only when the developer clicks Send. */
  postComment(cellId: string, text: string): Promise<void>;
  // changes made by the bees
  cellChanges(cellId: string): Promise<ChangeSummary>;
  fileDiff(cellId: string, path: string): Promise<FileDiff>;
  undoFiles(cellId: string, paths: string[]): Promise<void>;
  // storage
  storageReport(): Promise<StorageItem[]>;
  cleanup(o: CleanupOptions): Promise<{ freedBytes: number; removedTasks: number }>;
  // hive control
  saveConfig(c: Partial<Config> & { azurePat?: string }): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
  emergencyStop(): Promise<void>;
  openExternal(url: string): Promise<void>;
  openPath(path: string): Promise<void>;
  onChange(cb: () => void): () => void;
  onMoveProgress(cb: (p: MoveProgress) => void): () => void;
  /** A notification was clicked: open this page (and task). */
  onNavigate(cb: (p: { page: string; cellId?: string }) => void): () => void;
}

/**
 * The bees that work on a task, in order. A task given to chosen bees uses only those; otherwise
 * the normal line: switched-on bees that join every task, plus bug-only bees for bugs and
 * requirement-only bees for requirements.
 */
/** The bees whose work the Lead bee does itself, step by step, in one conversation. */
export const LEAD_STEPS: { key: string; step: string; from: string; tools: ToolKey[]; gate: boolean; when?: Bee['when']; timeoutMin: number; maxRetries: number; fallback: string }[] = [
  { key: 'understand', step: 'Understand', from: 'triage', tools: ['read', 'search', 'gitRead'], gate: false, timeoutMin: 15, maxRetries: 1, fallback: 'Understand the task: read it and the code it is about. Say whether it is a bug or a requirement, which files are involved, and what is unclear.' },
  { key: 'investigate', step: 'Investigate', from: 'investigator', tools: ['read', 'search', 'gitRead'], gate: true, when: 'bugs', timeoutMin: 30, maxRetries: 1, fallback: 'Find the cause of the bug before any code change.' },
  { key: 'plan', step: 'Plan', from: 'planner', tools: ['read', 'search', 'gitRead'], gate: true, timeoutMin: 30, maxRetries: 1, fallback: 'Write the plan: files, steps, tests. Give options only when there is a real choice.' },
  { key: 'code', step: 'Code', from: 'coder', tools: ['read', 'search', 'edit', 'build', 'gitRead'], gate: false, timeoutMin: 45, maxRetries: 2, fallback: 'Make the planned change, build, and run the tests near it.' },
  { key: 'test', step: 'Build and test', from: 'tester', tools: ['read', 'search', 'edit', 'build'], gate: false, timeoutMin: 30, maxRetries: 2, fallback: 'Add or update tests for the change and run them.' }
];

/** The bees that hand over to each other in "separate bees" mode; in Lead mode the Lead does their work. */
export const STEP_BEES = ['triage', 'investigator', 'planner', 'coder', 'tester'];

/** The Lead bee's steps, made from the Lead bee and the instructions of the bees whose work each step does. */
export function leadSteps(bees: Bee[]): Bee[] {
  const lead = bees.find((b) => b.id === 'lead');
  if (!lead) return [];
  return LEAD_STEPS.map((d, i) => {
    const src = bees.find((b) => b.id === d.from);
    return {
      id: `lead-${d.key}`,
      name: lead.name,
      step: d.step,
      session: 'lead',
      from: d.from,
      leadIntro: lead.instructions,
      role: lead.role,
      instructions: src?.instructions ?? d.fallback,
      model: lead.model,
      tools: d.tools,
      maxRetries: d.maxRetries,
      timeoutMin: Math.max(d.timeoutMin, src?.timeoutMin ?? 0),
      gate: d.gate,
      enabled: true,
      order: lead.order + i / 10,
      outcomes: src?.outcomes ?? (d.key === 'understand' ? ['question', 'too_large'] : d.key === 'investigate' || d.key === 'plan' ? ['question'] : []),
      when: d.when
    };
  });
}

/**
 * The bees that work on a task, in order. A task given to chosen bees gets those; otherwise the
 * Lead bee's steps (Lead mode) or the separate bees, then your own bees, the Reviewer and the
 * Reporter. Bug-only steps join bugs, requirement-only bees requirements.
 */
export function lineFor(cell: Pick<Cell, 'beeIds' | 'isBug'> & Partial<Pick<Cell, 'level' | 'fixReady' | 'beeMode'>>, bees: Bee[]): Bee[] {
  // A task keeps the way of working it started with (tasks from before 0.8 use separate bees).
  const mode = cell.beeMode ?? 'separate';
  const on = [...bees].filter((b) => b.enabled).sort((a, b) => a.order - b.order);
  const fits = (b: Bee) => {
    const w = b.when ?? 'all';
    return w === 'all' || (w === 'bugs' && cell.isBug === true) || (w === 'requirements' && cell.isBug === false);
  };
  let line: Bee[];
  if (cell.beeIds?.length) {
    // You chose the bees (in this order; a bee you gave the task to later comes last). Choosing the
    // Lead bee gives its steps. In Lead mode, the bees whose work the Lead does (Planner, Coder…)
    // become its steps, so the chosen bees share one conversation, like the Lead.
    const steps = leadSteps(bees);
    const leadOn = on.some((b) => b.id === 'lead');
    line = [];
    for (const id of cell.beeIds) {
      if (id === 'lead') {
        if (leadOn) line.push(...steps.filter(fits));
        continue;
      }
      const step = steps.find((s) => s.id === id);
      if (step) {
        if (leadOn) line.push(step);
        else {
          const own = on.find((b) => b.id === step.from);
          if (own) line.push(own);
        }
        continue;
      }
      const b = on.find((x) => x.id === id);
      if (!b) continue;
      const asStep = mode === 'lead' && leadOn && STEP_BEES.includes(b.id) ? steps.find((s) => s.from === b.id) : undefined;
      line.push(asStep ?? b);
    }
    return line;
  }
  const useLead = mode === 'lead' && on.some((b) => b.id === 'lead');
  if (useLead) {
    const steps = leadSteps(bees).filter(fits);
    const rest = on.filter((b) => b.id !== 'lead' && !STEP_BEES.includes(b.id) && !b.pickOnly && fits(b));
    // Your own bees come after the Lead's work, before the Reviewer and the Reporter.
    const late = (b: Bee) => b.id === 'reviewer' || b.id === 'reporter';
    line = [...steps, ...rest.filter((b) => !late(b)), ...rest.filter(late)];
  } else {
    line = on.filter((b) => b.id !== 'lead' && !b.pickOnly && fits(b));
  }
  // A bug whose fix the Investigator already gave skips the Plan step; a simple one skips the tests step
  // too (the Code step builds and runs the tests near the fix, the Reviewer checks it).
  const isInv = (b: Bee) => b.id === 'investigator' || b.id === 'lead-investigate';
  if (!line.some(isInv)) return line;
  const simple = cell.level === 'simple';
  if (!simple && !cell.fixReady) return line;
  return line.filter((b) => !['planner', 'lead-plan'].includes(b.id) && !(simple && ['tester', 'lead-test'].includes(b.id)));
}

/** Rules AutoHive always applies. Shown, never editable. */
export const BUILT_IN_RULES: Rule[] = [
  {
    id: 'builtin-pal',
    text: 'The PAL database is the shared admin database: read only. Bees never change it (no scripts that alter it, no indexes, no data changes). If a fix needs PAL, they give the script and an email draft for the DB team; AutoHive never sends it.',
    scope: 'tfvc',
    projectIds: [],
    beeIds: [],
    enabled: true,
    builtIn: true
  },
  {
    id: 'builtin-dev',
    text: 'We work only in DEV. Code, stored procedures, queries and SQL scripts move DEV → QA → UAT → PROD, so they are the same in every environment: read them in DEV and never ask whether UAT has a different version. From UAT or PROD the developer can give only logs, config files and URLs. Never ask for anything else there (running queries or scripts, database access, data exports, deployments, restarts or server checks): a dedicated team runs UAT and PROD. Whichever environment a bug is found in, it is fixed in DEV.',
    scope: 'all',
    projectIds: [],
    beeIds: [],
    enabled: true,
    builtIn: true
  },
  { id: 'builtin-vcs', text: 'Bees never check in, merge or deploy. You review every change.', scope: 'all', projectIds: [], beeIds: [], enabled: true, builtIn: true },
  { id: 'builtin-mail', text: 'Bees never send emails or comment on work items. Drafts are shown to you only.', scope: 'all', projectIds: [], beeIds: [], enabled: true, builtIn: true },
  { id: 'builtin-other', text: 'Other projects (connected, or allowed by you) are read only: bees may read them to understand a call between services, never change them.', scope: 'all', projectIds: [], beeIds: [], enabled: true, builtIn: true }
];

/** Does a rule apply to this project (and bee)? */
/** The built-in rules as you have them: your wording where you changed it, without the ones you deleted. */
export function builtInRules(edits: Config['builtInRules'] = {}): (Rule & { edited?: boolean; original?: string })[] {
  return BUILT_IN_RULES.filter((r) => !edits[r.id]?.deleted).map((r) => {
    const e = edits[r.id];
    return { ...r, text: e?.text?.trim() || r.text, offFor: e?.offFor ?? r.offFor, edited: !!e?.text?.trim() && e.text.trim() !== r.text, original: r.text };
  });
}

export function ruleApplies(r: Rule, project: Pick<Project, 'id' | 'vcs'> | null, beeId?: string | string[]): boolean {
  if (!r.enabled) return false;
  const ids = Array.isArray(beeId) ? beeId : beeId ? [beeId] : [];
  if (ids.length && r.beeIds.length && !r.beeIds.some((b) => ids.includes(b))) return false;
  if (project && r.offFor?.includes(project.id)) return false;
  if (!project) return r.scope === 'all';
  if (r.scope === 'tfvc') return project.vcs === 'tfvc';
  if (r.scope === 'git') return project.vcs === 'git';
  if (r.scope === 'projects') return r.projectIds.includes(project.id);
  return true;
}

export function rulesFor(project: Pick<Project, 'id' | 'vcs'> | null, own: Rule[], beeId?: string | string[], edits?: Config['builtInRules']): Rule[] {
  return [...builtInRules(edits), ...own].filter((r) => ruleApplies(r, project, beeId));
}
