import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { defaultBees, parseChecks, parseRequests } from '../src/main/bees';
import { Store } from '../src/main/db';
import { GitLike, Queen } from '../src/main/queen';
import type { BeeRunOptions, BeeRunResult, BeeRunner } from '../src/main/runner';
import { lineFor, normalizeProject, type Project } from '../src/shared/types';

const project: Project = normalizeProject({
  id: 'p1', vcs: 'tfvc', workMode: 'separate', pickUpMode: 'manual', name: 'TaskTrack', repoPath: '/repo', defaultBranch: 'main',
  profile: { kinds: ['.NET'], build: ['dotnet build'], test: ['dotnet test'], lint: [], needs: [] }
});

type Answer = { status: string; body?: string; extra?: Record<string, unknown> };
/** A pretend Claude Code: each bee answers from a list keyed by bee name. */
class Runner implements BeeRunner {
  calls: { bee: string; prompt: string; session?: { id: string; resume: boolean } }[] = [];
  constructor(private script: Record<string, Answer[]>) {}
  async run(o: BeeRunOptions): Promise<BeeRunResult> {
    const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
    this.calls.push({ bee, prompt: o.prompt, session: o.session });
    const list = this.script[bee] ?? [{ status: 'done' }];
    const a = list.length > 1 ? list.shift()! : list[0];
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
function queenWith(script: Record<string, Answer[]>, mode: 'manual' | 'semi' | 'full' = 'full') {
  const runner = new Runner(script);
  const queen = new Queen({ store: () => store, dataDir: () => dir, runner, git: new FakeGit(), azure: () => null, claudePath: () => 'claude', onChange: () => undefined });
  store.setConfig({ ...store.getConfig(), mode, paused: false, maxParallel: 1 });
  return { queen, runner };
}
async function settle(queen: Queen) {
  for (let i = 0; i < 200; i++) {
    await queen.tick();
    await new Promise((r) => setTimeout(r, 10));
    if (queen.runningCount === 0 && store.cells(['queued', 'running']).length === 0) return;
  }
  throw new Error('hive did not settle');
}
const names = (r: Runner) => r.calls.map((c) => c.bee);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flows-'));
  store = await Store.open(dir);
  for (const b of defaultBees()) store.saveBee(b);
  store.saveProject(project);
});

const checksBlock = '```autohive-checks\n[{"id":"A","title":"Who is blocking","env":"uat","kind":"sql","body":"SELECT * FROM sys.dm_exec_requests","proves":"blocking if rows","readOnly":true}]\n```';

describe('investigation-first bugs', () => {
  it('Triage says bug: the Investigator works in rounds with you, then stops for your decision', async () => {
    const { queen, runner } = queenWith({
      Triage: [{ status: 'done', extra: { kind: 'bug' } }],
      Investigator: [
        { status: 'question', body: `## Possible causes\n1. Blocking\n\n${checksBlock}` },
        { status: 'done', body: '## Root cause\nA full scan blocked by locks.\n## Fix needed?\ncode change' }
      ]
    });
    const c0 = queen.addCell('p1', 'GetNotificationUser times out', 'SQL timeout in UAT', null);
    await settle(queen);
    let c = store.cell(c0.id)!;
    expect(c.isBug).toBe(true);
    expect(c.status).toBe('question');
    expect(names(runner)).toEqual(['Triage', 'Investigator']);
    expect(c.thread).toHaveLength(1);
    expect(parseChecks(c.thread![0].text)[0]).toMatchObject({ id: 'A', env: 'uat', kind: 'sql', readOnly: true });
    // The investigator gets the bug rules and the PAL rule (TFVC project), and changes no files.
    const p1 = runner.calls[1].prompt;
    expect(p1).toContain('## This task is a bug');
    expect(p1).toContain('The PAL database is the shared admin database');
    expect(p1).toContain('autohive-request');

    queen.answer(c.id, 'Check A: no rows. We cannot lock shared tables.', ['result.png']);
    runner['script'].Investigator[0].extra = { limits: ['Never lock shared tables'] };
    await settle(queen);
    c = store.cell(c0.id)!;
    expect(c.status).toBe('approval');
    expect(c.approvalKind).toBe('rootcause');
    expect(c.note).toContain('Root cause found');
    expect(c.limits).toEqual(['Never lock shared tables']);
    expect(c.thread!.map((m) => m.from)).toEqual(['bee', 'you', 'bee']);
    expect(c.thread![1].files).toEqual(['result.png']);
    // The second round saw your results in the conversation.
    expect(runner.calls[2].prompt).toContain('Check A: no rows');
    // It carried on its own conversation (same session), so it got only what is new.
    expect(runner.calls[2].prompt).toContain('## New from the developer');
    expect(runner.calls[2].session).toEqual({ id: runner.calls[1].session!.id, resume: true });
    expect(runner.calls[1].session!.resume).toBe(false);

    // You decide to fix it: the Planner and the rest follow, with the investigation available.
    queen.approve(c.id, 'Use the login name');
    await settle(queen);
    c = store.cell(c0.id)!;
    expect(names(runner)).toEqual(['Triage', 'Investigator', 'Investigator', 'Planner', 'Coder', 'Tester', 'Reviewer', 'Reporter']);
    expect(runner.calls[3].prompt).toContain('Never lock shared tables');
    expect(c.decisions!.map((d) => d.kind)).toEqual(['answer', 'fix']);
  });

  it('finishes without a code change when you say so', async () => {
    const { queen, runner } = queenWith({ Investigator: [{ status: 'done', body: '## Root cause\nA nightly job.\n## Fix needed?\nno code change' }] });
    const c0 = queen.addCell('p1', 'Timeout', 'x', 225799, 'Bug');
    expect(c0.isBug).toBe(true); // work item type Bug
    await settle(queen);
    let c = store.cell(c0.id)!;
    expect(c.approvalKind).toBe('rootcause');
    await queen.finishNoCode(c.id, 'DBA moves the job');
    c = store.cell(c0.id)!;
    expect(c.status).toBe('merged');
    expect(names(runner)).toEqual(['Triage', 'Investigator']);
    expect(c.decisions!.at(-1)).toMatchObject({ kind: 'no-code', bee: 'Investigator' });
  });

  it('requirements skip the Investigator', async () => {
    const { queen, runner } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }] });
    queen.addCell('p1', 'Add export to Excel', 'x', null);
    await settle(queen);
    expect(names(runner)).toEqual(['Triage', 'Planner', 'Coder', 'Tester', 'Reviewer', 'Reporter']);
    expect(store.cells()[0].isBug).toBe(false);
  });
});

describe('one bee alone', () => {
  it('a task for the Tester alone runs only the Tester', async () => {
    const { queen, runner } = queenWith({});
    queen.addCell('p1', 'Test the export', 'x', null, 'Task', { beeIds: ['tester'] });
    await settle(queen);
    expect(names(runner)).toEqual(['Tester']);
    expect(store.cells()[0].status).toBe('honey');
  });

  it('a reading bee alone gives its answer as the honey, with nothing changed', async () => {
    const { queen, runner } = queenWith({ Reviewer: [{ status: 'changes', body: '1. Missing null check' }] });
    queen.addCell('p1', 'Review my changes', 'x', null, 'Task', { beeIds: ['reviewer'] });
    await settle(queen);
    const c = store.cells()[0];
    expect(names(runner)).toEqual(['Reviewer']);
    expect(c.status).toBe('honey');
    expect(c.note).toContain('Nothing in your code changed');
  });

  it('a pick-only bee never joins the normal line', () => {
    const bees = defaultBees().map((b) => (b.id === 'tester' ? { ...b, pickOnly: true } : b));
    expect(lineFor({ isBug: false }, bees).map((b) => b.id)).not.toContain('tester');
    expect(lineFor({ beeIds: ['tester'] }, bees).map((b) => b.id)).toEqual(['tester']);
  });
});

describe('rules and decisions', () => {
  it('gives your rules to the bees they apply to, and the Reviewer checks them', async () => {
    store.setConfig({
      ...store.getConfig(),
      rules: [
        { id: 'r1', text: 'SQL scripts keep the Modified By header', scope: 'tfvc', projectIds: [], beeIds: [], enabled: true },
        { id: 'r2', text: 'Only for the Coder', scope: 'all', projectIds: [], beeIds: ['coder'], enabled: true },
        { id: 'r3', text: 'Paused rule', scope: 'all', projectIds: [], beeIds: [], enabled: false },
        { id: 'r4', text: 'Git only', scope: 'git', projectIds: [], beeIds: [], enabled: true }
      ]
    });
    const { queen, runner } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }] });
    queen.addCell('p1', 'Feature', 'x', null);
    await settle(queen);
    const prompt = (bee: string) => runner.calls.find((c) => c.bee === bee)!.prompt;
    expect(prompt('Planner')).toContain('SQL scripts keep the Modified By header');
    expect(prompt('Planner')).not.toContain('Only for the Coder');
    expect(prompt('Coder')).toContain('Only for the Coder');
    expect(prompt('Coder')).not.toContain('Paused rule');
    expect(prompt('Coder')).not.toContain('Git only');
    expect(prompt('Reviewer')).toContain('A broken rule is a must-fix item');
  });

  it('keeps the option you chose with the Planner step, and each run keeps its own answer', async () => {
    const { queen } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }], Planner: [{ status: 'done', body: 'Plan v1' }] }, 'semi');
    const c0 = queen.addCell('p1', 'Feature', 'x', null);
    await settle(queen);
    let c = store.cell(c0.id)!;
    expect(c.status).toBe('approval');
    queen.approve(c.id, 'keep it small', 'Option D: Use the admin table');
    c = store.cell(c0.id)!;
    const runs = store.runs(c.id);
    expect(c.decisions).toEqual([expect.objectContaining({ kind: 'option', bee: 'Planner', runId: runs.at(-1)!.id, text: 'Option D: Use the admin table. keep it small' })]);
    expect(fs.readFileSync(runs.at(-1)!.outputFile!, 'utf8')).toBe('Plan v1');
    expect(runs.map((r) => path.basename(r.outputFile!))).toEqual(runs.map((r) => `run-${r.id}.md`));
  });

  it('reads DB team requests out of an answer', () => {
    const r = parseRequests('x\n```autohive-request\n{"title":"Index on NAME","why":"scan","script":"CREATE INDEX ...","rollback":"DROP INDEX ...","email":{"subject":"Approval needed","body":"Hi DB Team"}}\n```');
    expect(r).toEqual([{ title: 'Index on NAME', why: 'scan', script: 'CREATE INDEX ...', rollback: 'DROP INDEX ...', email: { subject: 'Approval needed', body: 'Hi DB Team' } }]);
  });
});

describe('usage limit per task, notes and related tasks', () => {
  it('stops at the per-task limit and carries on when you allow more', async () => {
    store.setConfig({ ...store.getConfig(), maxCostPerTaskUsd: 0.025 });
    const { queen, runner } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }] });
    const c0 = queen.addCell('p1', 'Feature', 'x', null);
    await settle(queen);
    let c = store.cell(c0.id)!;
    expect(c.status).toBe('escalated');
    expect(c.note).toContain('limit of $0.03');
    expect(names(runner)).toEqual(['Triage', 'Planner', 'Coder']);
    queen.allowMoreCost(c.id);
    await settle(queen);
    c = store.cell(c0.id)!;
    expect(c.status).toBe('honey'); // at least $0.50 more is allowed each time
    expect(c.costCap).toBeCloseTo(0.53);
    expect(c.decisions!.at(-1)!.text).toContain('Allowed $0.50 more');
  });

  it('gives the project notes and related tasks to the bees, and collects what they learned', async () => {
    store.saveProject({ ...project, notes: [{ id: 'n1', text: 'COMMON.CO_USERS is a synonym to [PAL].[PAL].[common].[CO_Users]', at: '' }] });
    const runner = new Runner({ Triage: [{ status: 'done', extra: { kind: 'requirement', learned: ['SVC logs are in the Logs folder of the SVC server', 'COMMON.CO_USERS is a synonym to [PAL].[PAL].[common].[CO_Users]'] } }] });
    const queen = new Queen({
      store: () => store, dataDir: () => dir, runner, git: new FakeGit(), azure: () => null, claudePath: () => 'claude', onChange: () => undefined,
      related: async () => ['#225799 GetNotificationUser times out (done): UPPER(NAME) scan blocked by locks.']
    });
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false, maxParallel: 1 });
    const c0 = queen.addCell('p1', 'Feature', 'x', null);
    await settle(queen);
    expect(runner.calls[0].prompt).toContain('COMMON.CO_USERS is a synonym');
    expect(runner.calls[0].prompt).toContain('#225799 GetNotificationUser times out');
    expect(store.cell(c0.id)!.learned).toEqual(['SVC logs are in the Logs folder of the SVC server']); // the known fact is not offered again
  });

  it('stops before starting when the project folder is gone', async () => {
    const queen = new Queen({
      store: () => store, dataDir: () => dir, runner: new Runner({}), git: new FakeGit(), azure: () => null, claudePath: () => 'claude', onChange: () => undefined,
      preflight: () => 'The project folder D:\\Projects\\X is not there any more.'
    });
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false, maxParallel: 1 });
    const c0 = queen.addCell('p1', 'Feature', 'x', null);
    await settle(queen);
    expect(store.cell(c0.id)).toMatchObject({ status: 'escalated', note: expect.stringContaining('not there any more') });
  });
});
