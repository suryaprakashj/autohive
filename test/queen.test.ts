import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { defaultBees } from '../src/main/bees';
import { Store } from '../src/main/db';
import { AzureLike, GitLike, Queen } from '../src/main/queen';
import type { BeeRunOptions, BeeRunResult, BeeRunner } from '../src/main/runner';
import { normalizeProject, type Project } from '../src/shared/types';

const project: Project = normalizeProject({
  id: 'p1', vcs: 'git', workMode: 'separate', pickUpMode: 'tag', name: 'Claims', repoPath: '/repo', defaultBranch: 'main', azureCollection: '', azureProject: 'Claims', azureRepo: 'claims-portal', azureRepoId: 'r1',
  tag: 'autohive', pickUpTypes: [], protectedPaths: ['Payments/'], enabled: true,
  profile: { kinds: ['.NET'], build: ['dotnet build Claims.sln'], test: ['dotnet test Claims.sln'], lint: [], needs: ['dotnet'] }
});

/** A pretend Claude Code: each bee answers from a script keyed by bee name in the prompt. */
class ScriptRunner implements BeeRunner {
  calls: BeeRunOptions[] = [];
  constructor(private script: Record<string, string[]>) {}
  async run(o: BeeRunOptions): Promise<BeeRunResult> {
    this.calls.push(o);
    const bee = /AutoHive: (\w+) bee/.exec(o.prompt)![1];
    const answers = this.script[bee] ?? ['done'];
    const status = answers.length > 1 ? answers.shift()! : answers[0];
    const q = status === 'question' ? ', "question": "Which limit?"' : '';
    o.onActivity('Reading src/Login.cs');
    return { text: `Work by ${bee}.\nAUTOHIVE_RESULT {"status": "${status}", "summary": "${bee} ${status}"${q}}`, isError: false, costUsd: 0.01, timedOut: false, stopped: false };
  }
}

class FakeGit implements GitLike {
  pushed: string[] = [];
  async createWorktree(_r: string, wt: string) {
    fs.mkdirSync(wt, { recursive: true });
  }
  async removeWorktree() {}
  async commitAll() {
    return true;
  }
  async changedFiles() {
    return ['src/Login.cs'];
  }
  async push(_w: string, b: string) {
    this.pushed.push(b);
  }
}

class FakeAzure implements AzureLike {
  comments: string[] = [];
  prs = 0;
  async taggedWorkItems() {
    return [{ id: 4821, title: 'Login fails with capital letters', type: 'User Story', state: 'New', description: 'Users cannot log in.', url: '' }];
  }
  async myWorkItems() {
    return this.taggedWorkItems();
  }
  async queryWorkItems() {
    return this.taggedWorkItems();
  }
  async comment(_p: string, _id: number, text: string) {
    this.comments.push(text);
  }
  async findPullRequest() {
    return null;
  }
  async createPullRequest() {
    this.prs++;
    return { id: 77, url: 'https://dev.azure.com/org/Claims/_git/r1/pullrequest/77' };
  }
}

let dir: string;
let store: Store;

async function hive(script: Record<string, string[]>, mode: 'manual' | 'semi' | 'full') {
  const runner = new ScriptRunner(script);
  const git = new FakeGit();
  const azure = new FakeAzure();
  const queen = new Queen({ store: () => store, dataDir: () => dir, runner, git, azure: () => azure, claudePath: () => 'claude', onChange: () => undefined });
  store.setConfig({ ...store.getConfig(), mode, paused: false, maxParallel: 1 });
  return { queen, runner, git, azure };
}

/** Run the loop until nothing is queued or running. */
async function settle(queen: Queen) {
  for (let i = 0; i < 200; i++) {
    await queen.tick();
    await new Promise((r) => setTimeout(r, 10));
    if (queen.runningCount === 0 && store.cells(['queued', 'running']).length === 0) return;
  }
  throw new Error('hive did not settle');
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-'));
  store = await Store.open(dir);
  for (const b of defaultBees()) store.saveBee(b);
  store.saveProject(project);
});

describe('Queen', () => {
  it('full auto: picks up a work item and takes it all the way to a pull request', async () => {
    const { queen, git, azure, runner } = await hive({}, 'full');
    expect(await queen.pickUp()).toBe(1);
    expect(await queen.pickUp()).toBe(0); // never picks the same work item twice
    await settle(queen);
    const [c] = store.cells();
    expect(c.status).toBe('honey');
    expect(c.prUrl).toContain('pullrequest/77');
    expect(git.pushed).toEqual([c.branch]);
    expect(c.branch).toBe('autohive/4821-login-fails-with-capital');
    expect(azure.prs).toBe(1);
    expect(runner.calls.map((x) => /AutoHive: (\w+)/.exec(x.prompt)![1])).toEqual(['Triage', 'Planner', 'Coder', 'Tester', 'Reviewer', 'Reporter']);
    expect(c.costUsd).toBeCloseTo(0.06);
    // the Coder may edit and run the project's commands; the Planner may not edit
    const coder = runner.calls[2].allowedTools;
    expect(coder).toContain('Edit');
    expect(coder).toContain('Bash(dotnet test Claims.sln)');
    expect(runner.calls[1].allowedTools).not.toContain('Edit');
  });

  it('semi-auto: stops after the planner for approval, then continues', async () => {
    const { queen } = await hive({}, 'semi');
    await queen.pickUp();
    await settle(queen);
    let c = store.cells()[0];
    expect(c.status).toBe('approval');
    expect(c.stageIndex).toBe(1); // planner
    queen.approve(c.id);
    await settle(queen);
    c = store.cells()[0];
    expect(c.status).toBe('honey');
  });

  it('manual: stops after every bee and before pushing', async () => {
    const { queen, git } = await hive({}, 'manual');
    await queen.pickUp();
    let stops = 0;
    for (;;) {
      await settle(queen);
      const c = store.cells()[0];
      if (c.status !== 'approval') break;
      stops++;
      if (c.approvalKind === 'push') expect(git.pushed).toEqual([]);
      queen.approve(c.id);
    }
    expect(stops).toBe(7); // six bees + the push
    expect(store.cells()[0].status).toBe('honey');
  });

  it('a question parks the cell, and the answer reaches the bee', async () => {
    const { queen, azure, runner } = await hive({ Planner: ['question', 'done'] }, 'full');
    await queen.pickUp();
    await settle(queen);
    let c = store.cells()[0];
    expect(c.status).toBe('question');
    expect(c.question).toBe('Which limit?');
    expect(azure.comments).toEqual([]); // nothing is posted on its own
    queen.answer(c.id, '100 per minute');
    await settle(queen);
    c = store.cells()[0];
    expect(c.status).toBe('honey');
    const plannerAgain = runner.calls.filter((x) => x.prompt.includes('AutoHive: Planner'))[1];
    expect(plannerAgain.prompt).toContain('100 per minute');
  });

  it('reviewer changes send the cell back to the coder with the notes', async () => {
    const { queen, runner } = await hive({ Reviewer: ['changes', 'done'] }, 'full');
    await queen.pickUp();
    await settle(queen);
    const names = runner.calls.map((x) => /AutoHive: (\w+)/.exec(x.prompt)![1]);
    expect(names).toEqual(['Triage', 'Planner', 'Coder', 'Tester', 'Reviewer', 'Coder', 'Tester', 'Reviewer', 'Reporter']);
    expect(runner.calls[5].prompt).toContain('Reviewer notes to fix');
    expect(store.cells()[0].status).toBe('honey');
  });

  it('escalates after the try limit instead of looping forever', async () => {
    const { queen } = await hive({ Tester: ['failed'] }, 'full');
    await queen.pickUp();
    await settle(queen);
    const c = store.cells()[0];
    expect(c.status).toBe('escalated');
    expect(c.note).toContain('Tester bee could not finish after 3 tries');
    queen.retry(c.id, 'the snapshots may be refreshed');
    expect(store.cells()[0].humanNotes).toContain('Hint: the snapshots may be refreshed');
  });

  it('respects the daily limit and the pause switch', async () => {
    const { queen } = await hive({}, 'full');
    store.setConfig({ ...store.getConfig(), maxPerDay: 1 });
    queen.addCell('p1', 'One', 'x', null);
    queen.addCell('p1', 'Two', 'x', null);
    await settle(queen).catch(() => undefined); // the loop also picks up the tagged work item
    const statuses = store.cells().map((c) => c.status);
    expect(statuses.filter((s) => s === 'honey')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'queued')).toHaveLength(2);
    store.setConfig({ ...store.getConfig(), paused: true, maxPerDay: 5 });
    await queen.tick();
    expect(queen.runningCount).toBe(0);
  });

  it('posts a comment only when the developer sends one', async () => {
    const { queen, azure } = await hive({ Planner: ['question', 'done'] }, 'full');
    await queen.pickUp();
    await settle(queen);
    const c = store.cells()[0];
    expect(azure.comments).toEqual([]);
    await queen.postComment(c.id, 'Question from AutoHive: Which limit?');
    expect(azure.comments).toEqual(['Question from AutoHive: Which limit?']);
    expect(store.cell(c.id)!.comments![0].text).toBe('Question from AutoHive: Which limit?');
    queen.addCell('p1', 'No work item', 'x', null);
    await expect(queen.postComment(store.cells()[1].id, 'x')).rejects.toThrow(/not linked/);
  });

  it('stops at once, without retrying, when Claude Code is not signed in', async () => {
    const runner = { calls: 0, async run() { this.calls++; return { text: 'Not logged in · Please run /login', isError: true, costUsd: 0, timedOut: false, stopped: false }; } };
    const queen = new Queen({ store: () => store, dataDir: () => dir, runner, git: new FakeGit(), azure: () => null, claudePath: () => 'claude', onChange: () => undefined });
    store.setConfig({ ...store.getConfig(), mode: 'full', paused: false });
    queen.addCell('p1', 'Login', 'x', null);
    await settle(queen);
    const c = store.cells()[0];
    expect(c.status).toBe('escalated');
    expect(c.note).toContain('/login');
    expect(runner.calls).toBe(1);
  });

  it('picks up only for projects set to pick up on their own', async () => {
    const { queen } = await hive({}, 'semi');
    store.saveProject({ ...project, pickUpMode: 'manual' });
    expect(await queen.pickUp()).toBe(0);
    store.saveProject({ ...project, pickUpMode: 'assigned' });
    expect(await queen.pickUp()).toBe(1);
    store.saveProject({ ...project, id: 'p2', pickUpMode: 'query', queryId: '' });
    expect(await queen.pickUp()).toBe(0); // no query chosen yet
  });

  it('the database survives closing and reopening', async () => {
    const { queen } = await hive({}, 'semi');
    queen.addCell('p1', 'Keep me', 'x', 12);
    store.close();
    store = await Store.open(dir);
    expect(store.cells()[0].title).toBe('Keep me');
    expect(store.hasWorkItem('p1', 12)).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'backups')).length).toBe(1);
  });
});
