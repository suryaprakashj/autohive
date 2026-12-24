import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildPrompt, defaultBees, followUpPrompt, investigatorBee, OLD_INVESTIGATOR, parseAccess, withoutBlocks } from '../src/main/bees';
import { Store } from '../src/main/db';
import { findProjectFolders, matchScore, otherProjects, readsInOthers, workspaceFolders } from '../src/main/others';
import { GitLike, Queen } from '../src/main/queen';
import type { BeeRunOptions, BeeRunResult, BeeRunner } from '../src/main/runner';
import { isMissingSession } from '../src/main/runner';
import { beeHookSettings, guardHookScript } from '../src/main/tfvc';
import { BUILT_IN_RULES, normalizeProject, rulesFor, type Cell, type Project } from '../src/shared/types';

type Answer = { status: string; body?: string; extra?: Record<string, unknown>; missing?: boolean };
class Runner implements BeeRunner {
  calls: { bee: string; prompt: string; session?: { id: string; resume: boolean }; addDirs: string[]; settings?: string }[] = [];
  constructor(private script: Record<string, Answer[]>) {}
  async run(o: BeeRunOptions): Promise<BeeRunResult> {
    const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
    this.calls.push({ bee, prompt: o.prompt, session: o.session, addDirs: o.addDirs, settings: o.settings });
    const list = this.script[bee] ?? [{ status: 'done' }];
    const a = list.length > 1 ? list.shift()! : list[0];
    if (a.missing && o.session?.resume) {
      a.missing = false;
      return { text: 'No conversation found with session ID: x', isError: true, costUsd: 0, timedOut: false, stopped: false, tools: [], sessionMissing: true };
    }
    const j = { status: a.status, summary: `${bee} ${a.status}`, ...(a.extra ?? {}) };
    return { text: `${a.body ?? `Work by ${bee}.`}\nAUTOHIVE_RESULT ${JSON.stringify(j)}`, isError: false, costUsd: 0.01, timedOut: false, stopped: false, tools: [] };
  }
}
class FakeGit implements GitLike {
  async createWorktree(_r: string, wt: string) {
    fs.mkdirSync(wt, { recursive: true });
  }
  async removeWorktree() {}
  async commitAll() {
    return true;
  }
  async changedFiles() {
    return ['src/A.cs'];
  }
  async push() {}
}

let dir: string;
let store: Store;
let project: Project;
let other: Project;
function queenWith(script: Record<string, Answer[]>, mode: 'manual' | 'semi' | 'full' = 'full', env: NodeJS.ProcessEnv = {}) {
  const runner = new Runner(script);
  const queen = new Queen({ store: () => store, dataDir: () => dir, runner, git: new FakeGit(), azure: () => null, claudePath: () => 'claude', onChange: () => undefined, env });
  store.setConfig({ ...store.getConfig(), mode, paused: false, maxParallel: 1 });
  return { queen, runner };
}
async function settle(queen: Queen) {
  for (let i = 0; i < 300; i++) {
    await queen.tick();
    await new Promise((r) => setTimeout(r, 10));
    if (queen.runningCount === 0 && store.cells(['queued', 'running']).length === 0) return;
  }
  throw new Error('hive did not settle');
}
const names = (r: Runner) => r.calls.map((c) => c.bee);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v07-'));
  for (const d of ['ws/TaskScheduler', 'ws/TaskTrack/DEV_Feature_Office/TaskTrack.Api', 'ws/Voyage']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  project = normalizeProject({
    id: 'p1', vcs: 'tfvc', workMode: 'separate', pickUpMode: 'manual', name: 'TaskScheduler', repoPath: path.join(dir, 'ws/TaskScheduler'), defaultBranch: 'main',
    profile: { kinds: ['.NET'], build: ['dotnet build'], test: ['dotnet test'], lint: [], needs: [] }
  });
  other = normalizeProject({ id: 'p2', vcs: 'tfvc', workMode: 'direct', name: 'TaskTrack - DEV_Feature_Office', repoPath: path.join(dir, 'ws/TaskTrack/DEV_Feature_Office') });
  store = await Store.open(dir);
  for (const b of defaultBees()) store.saveBee(b);
  store.saveProject(project);
  store.saveProject(other);
});

const fixBody = '## Root cause\nint.Parse overflows on task IDs above 2,147,483,647 (EmailNotificationService.cs line 356).\n## The fix\nUse long.TryParse.\n## How to verify\nSend a reminder for task 3000000000.';

describe('simple bugs go fast (change 6)', () => {
  it('a simple bug: cause and fix, then Coder, Reviewer, Reporter; no Planner, no Tester, no checks', async () => {
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [{ status: 'done', body: fixBody, extra: { level: 'simple', levelWhy: 'The stack trace points at int.Parse.' } }]
    });
    const c0 = queen.addCell('p1', 'Reminder mail crashes', 'OverflowException at EmailNotificationService.cs:356', null);
    await settle(queen);
    const c = store.cell(c0.id)!;
    expect(c.level).toBe('simple');
    expect(c.levelWhy).toContain('stack trace');
    expect(c.fixReady).toBe(true);
    expect(names(runner)).toEqual(['Triage', 'Investigator', 'Coder', 'Reviewer', 'Reporter']);
    // The Coder is told to make exactly the Investigator's fix.
    expect(runner.calls[2].prompt).toContain('This is a simple bug');
    expect(c.decisions!.map((d) => d.kind)).toContain('fix');
    expect(c.status).toBe('honey');
  });

  it('Manual mode: stops with "Fix it" (quickfix) and goes to the Coder when you approve', async () => {
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [{ status: 'done', body: fixBody, extra: { level: 'simple' } }]
    }, 'manual');
    const c0 = queen.addCell('p1', 'Reminder mail crashes', 'x', null);
    await settle(queen);
    queen.approve(c0.id); // after Triage
    await settle(queen);
    let c = store.cell(c0.id)!;
    expect(c.status).toBe('approval');
    expect(c.approvalKind).toBe('quickfix');
    queen.approve(c0.id);
    await settle(queen);
    c = store.cell(c0.id)!;
    expect(names(runner).slice(0, 3)).toEqual(['Triage', 'Investigator', 'Coder']);
  });

  it('a complex bug still stops for your decision on the root cause, and the Planner runs after it', async () => {
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [{ status: 'done', body: '## Root cause\nBlocking.\n## Fix needed?\ncode change', extra: { level: 'complex' } }]
    });
    const c0 = queen.addCell('p1', 'Timeout in UAT', 'x', null);
    await settle(queen);
    expect(store.cell(c0.id)!.approvalKind).toBe('rootcause');
    queen.approve(c0.id);
    await settle(queen);
    expect(names(runner)).toEqual(['Triage', 'Investigator', 'Planner', 'Coder', 'Tester', 'Reviewer', 'Reporter']);
  });

  it('"This is simple, just fix it" sends the Investigator back with that instruction; "Investigate fully" makes it complex', async () => {
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [
        { status: 'question', body: '```autohive-checks\n[{"id":"A","title":"x","env":"dev","kind":"sql","body":"SELECT 1","proves":"y"}]\n```' },
        { status: 'done', body: fixBody, extra: { level: 'simple' } }
      ]
    });
    const c0 = queen.addCell('p1', 'Crash', 'x', null);
    await settle(queen);
    expect(store.cell(c0.id)!.status).toBe('question');
    queen.setDepth(c0.id, 'quick');
    await settle(queen);
    const c = store.cell(c0.id)!;
    expect(c.depth).toBe('quick');
    expect(runner.calls[2].prompt).toContain('This is a simple bug: give me the cause and the fix now');
    expect(runner.calls[2].prompt).toContain('The developer says this is a simple bug');
    expect(c.status).toBe('honey');

    // "Investigate fully" on a new one: the level the bee reports cannot go below complex.
    const q2 = queenWith({ Triage: [{ status: 'done', extra: { kind: 'bug' } }], Investigator: [{ status: 'done', body: fixBody, extra: { level: 'simple' } }] });
    const d0 = q2.queen.addCell('p1', 'Crash 2', 'x', null, 'Bug', { depth: 'full' });
    await settle(q2.queen);
    const d = store.cell(d0.id)!;
    expect(d.level).toBe('complex');
    expect(d.approvalKind).toBe('rootcause');
    expect(q2.runner.calls[1].prompt).toContain('full investigation');
  });

  it('the Investigator starts with a quick look, and old saved instructions are recognised for the update', () => {
    const inv = investigatorBee();
    expect(inv.instructions).toContain('Start quick; go deeper only when needed');
    expect(inv.instructions).toContain('uat-info');
    expect(inv.instructions).not.toMatch(/at least three/);
    expect(OLD_INVESTIGATOR.test(inv.instructions)).toBe(false);
    expect(OLD_INVESTIGATOR.test('Later rounds...\nFirst round:\n1. Understand: the reported')).toBe(true);
  });
});

describe('we work only in DEV (change 2)', () => {
  it('is a built-in rule for every project and bee', () => {
    const r = BUILT_IN_RULES.find((x) => x.id === 'builtin-dev')!;
    expect(r.text).toContain('only logs, config files and URLs');
    expect(r.text).toContain('DEV → QA → UAT → PROD');
    expect(rulesFor({ id: 'p9', vcs: 'git' }, [], 'coder').map((x) => x.id)).toContain('builtin-dev');
  });
});

describe('the bee works like a chat (change 3)', () => {
  it('each bee keeps one conversation; a lost one starts again with the whole task', async () => {
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [
        { status: 'question', body: 'Which log?' },
        { status: 'done', body: fixBody, extra: { level: 'simple' }, missing: true }
      ]
    });
    const c0 = queen.addCell('p1', 'Crash', 'x', null);
    await settle(queen);
    queen.answer(c0.id, 'The scheduler log, attached.');
    await settle(queen);
    const inv = runner.calls.filter((c) => c.bee === 'Investigator');
    expect(inv[0].session!.resume).toBe(false);
    expect(inv[1].session).toEqual({ id: inv[0].session!.id, resume: true });
    // The conversation was gone: a new one, with the whole task (the answer is in its conversation section).
    expect(inv[2].session!.resume).toBe(false);
    expect(inv[2].session!.id).not.toBe(inv[0].session!.id);
    expect(inv[2].prompt).toContain('## Conversation with the developer');
    expect(store.cell(c0.id)!.sessions!.investigator.id).toBe(inv[2].session!.id);
  });

  it('writing while the task waits for your OK: the bee answers, then it waits as before', async () => {
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [
        { status: 'done', body: '## Root cause\nBlocking.\n## Fix needed?\ncode change', extra: { level: 'complex' } },
        { status: 'done', body: 'Because the scan reads 2 million rows while the job holds locks.' }
      ]
    });
    const c0 = queen.addCell('p1', 'Timeout', 'x', null);
    await settle(queen);
    const before = fs.readFileSync(path.join(dir, 'cells', c0.id, '02-investigator.md'), 'utf8');
    queen.chat(c0.id, 'Why do you think it is blocking?');
    await settle(queen);
    const c = store.cell(c0.id)!;
    expect(c.status).toBe('approval');
    expect(c.approvalKind).toBe('rootcause');
    expect(c.chat).toBeUndefined();
    expect(c.thread!.map((m) => m.from)).toEqual(['bee', 'you', 'bee']);
    expect(c.thread!.at(-1)!.text).toContain('2 million rows');
    const last = runner.calls.at(-1)!;
    expect(last.bee).toBe('Investigator');
    expect(last.session!.resume).toBe(true);
    expect(last.prompt).toContain('Why do you think it is blocking?');
    expect(last.prompt).toContain('talking with you while the task waits');
    expect(store.runs(c0.id).at(-1)!.chat).toBe(true);
    // A plain chat answer does not replace the root cause the Planner and Coder read.
    expect(fs.readFileSync(path.join(dir, 'cells', c0.id, '02-investigator.md'), 'utf8')).toBe(before);
  });

  it('while a bee works, your message waits for its next turn; finished tasks refuse', async () => {
    const { queen } = queenWith({});
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    queen.chat(c0.id, 'Also check the Excel export.');
    const c = store.cell(c0.id)!;
    expect(c.status).toBe('queued');
    expect(c.humanNotes.at(-1)).toContain('Also check the Excel export.');
    await queen.cancel(c0.id);
    expect(() => queen.chat(c0.id, 'hello')).toThrow(/finished/);
  });

  it('prompts sound like a colleague and give real folders, not AutoHive names', () => {
    const cell = { id: 'c1', title: 'x', description: 'y', kind: 'Bug', humanNotes: [], isBug: true, thread: [] } as unknown as Cell;
    const bee = investigatorBee();
    const ctx = { bee, cell, project, stageNumber: 2, stageCount: 7, previous: [], folder: project.repoPath, others: [{ name: other.name, path: other.repoPath, kind: 'project' as const }], canAskAccess: true };
    const p = buildPrompt(ctx);
    expect(p).toContain('## How to work');
    expect(p).toContain(`This task's project, TaskScheduler: ${project.repoPath}`);
    expect(p).toContain(`TaskTrack - DEV_Feature_Office: ${other.repoPath}`);
    expect(p).toContain('are labels, not folders');
    expect(p).toContain('```autohive-access');
    expect(p).toContain('"level": "simple|medium|complex"');
    const f = followUpPrompt({ ...ctx, since: { thread: 0, notes: 0 }, chatTurn: true });
    expect(f).toContain('carrying on');
    expect(f).toContain('Answer them directly');
  });
});

describe('bees read other projects (change 1)', () => {
  it('your other AutoHive projects are readable (added dirs) and kept read only by a hook; the prompt names them', async () => {
    const { queen, runner } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }] });
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    const coder = runner.calls.find((c) => c.bee === 'Coder')!;
    expect(coder.addDirs).toContain(other.repoPath);
    const hooks = JSON.parse(coder.settings!);
    expect(hooks.hooks.PreToolUse[0].matcher).toBe('Edit|Write|MultiEdit|NotebookEdit');
    // Reading bees need no guard.
    const triage = runner.calls.find((c) => c.bee === 'Triage')!;
    expect(triage.settings).toBeUndefined();
    expect(triage.prompt).toContain(other.repoPath);
    expect(store.cell(c0.id)!.status).toBe('honey');
  });

  it('with "Ask before" on, other projects are not readable until connected or allowed', () => {
    const cell = { id: 'c', access: [] } as unknown as Cell;
    expect(otherProjects(cell, project, [project, other], { askBeforeOtherProject: true })).toEqual([]);
    const connected = { ...project, connected: [{ projectId: 'p2', name: 'x', path: '', how: 'api' as const }] };
    expect(otherProjects(cell, connected, [connected, other], { askBeforeOtherProject: true })).toEqual([{ name: other.name, path: other.repoPath, how: 'api', kind: 'connected' }]);
  });

  it('a bee asks for a project it cannot see: candidates are found; Always allow connects it and the bee carries on', async () => {
    store.setConfig({ ...store.getConfig(), askBeforeOtherProject: true });
    const access = '```autohive-access\n{"name": "TaskTrack.Api", "why": "see what the API does with the POST", "hints": ["NotificationController"]}\n```';
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [
        { status: 'question', body: `The scheduler posts to the TaskTrack API.\n${access}` },
        { status: 'done', body: fixBody, extra: { level: 'simple' } }
      ]
    });
    store.setConfig({ ...store.getConfig(), askBeforeOtherProject: true });
    const c0 = queen.addCell('p1', 'Reminder not sent', 'x', null);
    await settle(queen);
    let c = store.cell(c0.id)!;
    expect(c.status).toBe('question');
    expect(c.question).toContain('asks to read TaskTrack.Api');
    const req = c.pendingAccess![0];
    expect(req.why).toContain('POST');
    // Your AutoHive project TaskTrack is the best match, and the TaskTrack.Api folder next to it is found too.
    expect(req.candidates[0].projectId).toBe('p2');
    expect(req.candidates.map((x) => x.path)).toContain(path.join(dir, 'ws/TaskTrack/DEV_Feature_Office/TaskTrack.Api'));
    // Never the task's own project, and no project that does not match.
    expect(req.candidates.some((x) => x.projectId === 'p1')).toBe(false);
    expect(withoutBlocks(c.thread![0].text)).not.toContain('autohive-access');

    queen.grantAccess(c0.id, req.id, 'always', other.repoPath);
    await settle(queen);
    c = store.cell(c0.id)!;
    expect(c.pendingAccess).toEqual([]);
    expect(store.projects().find((p) => p.id === 'p1')!.connected).toEqual([{ projectId: 'p2', name: other.name, path: other.repoPath, how: 'api' }]);
    const next = runner.calls.filter((x) => x.bee === 'Investigator')[1];
    expect(next.addDirs).toContain(other.repoPath);
    expect(next.prompt).toContain(`Yes, you may read`);
    expect(c.status).toBe('honey');
  });

  it('Deny: the bee carries on without it', async () => {
    store.setConfig({ ...store.getConfig(), askBeforeOtherProject: true });
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [{ status: 'question', body: '```autohive-access\n{"name": "Billing.Api", "why": "x"}\n```' }, { status: 'done', body: fixBody, extra: { level: 'simple' } }]
    });
    store.setConfig({ ...store.getConfig(), askBeforeOtherProject: true });
    const c0 = queen.addCell('p1', 'x', 'x', null);
    await settle(queen);
    const req = store.cell(c0.id)!.pendingAccess![0];
    expect(() => queen.grantAccess(c0.id, req.id, 'task')).toThrow(/folder/);
    queen.grantAccess(c0.id, req.id, 'deny');
    await settle(queen);
    expect(runner.calls.filter((x) => x.bee === 'Investigator')[1].prompt).toContain('No, you cannot read Billing.Api');
  });

  it('finds folders by name, in your projects and Visual Studio workspaces', () => {
    expect(matchScore('TaskTrack.Api', 'TaskTrack.Api')).toBeGreaterThan(matchScore('TaskTrack.Api', 'TaskTrack'));
    expect(matchScore('TaskTrack.Api', 'Voyage')).toBe(0);
    const local = path.join(dir, 'local');
    const cache = path.join(local, 'Microsoft', 'Team Foundation', '8.0', 'Cache');
    fs.mkdirSync(cache, { recursive: true });
    const mapped = path.join(dir, 'tfs/Notifications');
    fs.mkdirSync(path.join(mapped, 'Contoso.Notification.Api'), { recursive: true });
    fs.writeFileSync(path.join(cache, 'VersionControl.config'), `<VersionControlServer><Servers><ServerInfo uri="https://tfs/x"><WorkspaceInfo name="W"><MappedPaths><MappedPath path="${mapped}" /></MappedPaths></WorkspaceInfo></ServerInfo></Servers></VersionControlServer>`);
    expect(workspaceFolders({ LOCALAPPDATA: local })).toEqual([mapped]);
    const found = findProjectFolders('Notification.Api', [project], { LOCALAPPDATA: local });
    expect(found[0]).toMatchObject({ path: path.join(mapped, 'Contoso.Notification.Api'), from: 'Your TFVC workspaces' });
  });

  it('records which files a bee read in other projects', () => {
    const others = [{ name: 'TaskTrack', path: other.repoPath, kind: 'project' as const }];
    const tools = [
      { name: 'Read', input: { file_path: path.join(other.repoPath, 'TaskTrack.Api', 'NotificationController.cs') } },
      { name: 'Read', input: { file_path: path.join(project.repoPath, 'A.cs') } }
    ];
    expect(readsInOthers(tools, others)).toEqual([{ name: 'TaskTrack', files: ['NotificationController.cs'] }]);
  });

  it('parses access requests and builds the guard hook', () => {
    expect(parseAccess('```autohive-access\n[{"name":"A.Api","why":"w","hints":["X"]},{"name":""}]\n```')).toEqual([{ name: 'A.Api', why: 'w', hints: ['X'] }]);
    const script = guardHookScript(["D:\\Projects\\Task'Scheduler\\", 'C:\\Data\\cells\\c1']);
    expect(script).toContain("'D:\\Projects\\Task''Scheduler'");
    expect(script).toContain('exit 2');
    expect(beeHookSettings({})).toBeUndefined();
    const both = JSON.parse(beeHookSettings({ tfPath: 'C:\\tf.exe', writeRoots: ['D:\\x'] })!);
    expect(both.hooks.PreToolUse[0].hooks).toHaveLength(2);
    expect(isMissingSession('No conversation found with session ID: abc')).toBe(true);
  });
});
