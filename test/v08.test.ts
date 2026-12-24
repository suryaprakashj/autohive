import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildPrompt, defaultBees, whatYouCanDo } from '../src/main/bees';
import { Store } from '../src/main/db';
import { GitLike, Queen, readOnlyInPlan, shortReason } from '../src/main/queen';
import { ClaudeRunner, isReadOnlyError, isRefusal, noteResume, noteSuspend, type BeeRunOptions, type BeeRunResult, type BeeRunner } from '../src/main/runner';
import { builtInRules, leadSteps, lineFor, normalizeProject, rulesFor, type Cell, type Project } from '../src/shared/types';

type Answer = { status: string; body?: string; extra?: Record<string, unknown>; result?: Partial<BeeRunResult> };
/** A pretend Claude: answers by bee and step ("Lead:Plan", "Reviewer"). */
class Runner implements BeeRunner {
  calls: { who: string; prompt: string; session?: { id: string; resume: boolean }; tools: string[] }[] = [];
  constructor(private script: Record<string, Answer[]>) {}
  async run(o: BeeRunOptions): Promise<BeeRunResult> {
    const m = /AutoHive: (\w+) bee(?:, step ([\w ]+?))?(?:,| \()/.exec(o.prompt)!;
    const who = m[2] ? `${m[1]}:${m[2]}` : m[1];
    this.calls.push({ who, prompt: o.prompt, session: o.session, tools: o.allowedTools });
    const list = this.script[who] ?? [{ status: 'done' }];
    const a = list.length > 1 ? list.shift()! : list[0];
    const j = { status: a.status, summary: `${who} ${a.status}`, ...(a.extra ?? {}) };
    return { text: `${a.body ?? `Work by ${who}.`}\nAUTOHIVE_RESULT ${JSON.stringify(j)}`, isError: false, costUsd: 0.01, timedOut: false, stopped: false, tools: [], ...(a.result ?? {}) };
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
function queenWith(script: Record<string, Answer[]>, mode: 'manual' | 'semi' | 'full' = 'full', beeMode: 'lead' | 'separate' = 'lead') {
  const runner = new Runner(script);
  const queen = new Queen({ store: () => store, dataDir: () => dir, runner, git: new FakeGit(), azure: () => null, claudePath: () => 'claude', onChange: () => undefined, env: {} });
  store.setConfig({ ...store.getConfig(), mode, paused: false, maxParallel: 1, beeMode });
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
const who = (r: Runner) => r.calls.map((c) => c.who);
const fixBody = '## Root cause\nint.Parse overflows.\n## The fix\nUse long.TryParse.\n## How to verify\nA big ID.';

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v08-'));
  fs.mkdirSync(path.join(dir, 'repo'));
  project = normalizeProject({
    id: 'p1', vcs: 'git', workMode: 'separate', pickUpMode: 'manual', name: 'Crew', repoPath: path.join(dir, 'repo'), defaultBranch: 'main',
    profile: { kinds: ['.NET'], build: ['dotnet build'], test: ['dotnet test'], lint: [], needs: [] }
  });
  store = await Store.open(dir);
  for (const b of defaultBees()) store.saveBee(b);
  store.saveProject(project);
});

describe('the Lead bee (change 2)', () => {
  it('does a requirement in one conversation, step by step; reading steps cannot edit; Reviewer and Reporter are separate', async () => {
    const { queen, runner } = queenWith({ 'Lead:Understand': [{ status: 'done', extra: { kind: 'requirement' } }] });
    const c0 = queen.addCell('p1', 'Export the crew budget to Excel', 'x', null);
    await settle(queen);
    const c = store.cell(c0.id)!;
    expect(c.beeMode).toBe('lead');
    expect(who(runner)).toEqual(['Lead:Understand', 'Lead:Plan', 'Lead:Code', 'Lead:Build and test', 'Reviewer', 'Reporter']);
    const lead = runner.calls.filter((x) => x.who.startsWith('Lead'));
    // One conversation: started once, then carried on.
    expect(lead[0].session!.resume).toBe(false);
    for (const x of lead.slice(1)) expect(x.session).toEqual({ id: lead[0].session!.id, resume: true });
    expect(lead[0].prompt).toContain('## How you work');
    expect(lead[1].prompt).toContain('## Next step: Plan');
    expect(lead[2].prompt).toContain('## Next step: Code');
    // Before Code it can only read; Code can edit.
    expect(lead[1].tools).not.toContain('Edit');
    expect(lead[2].tools).toContain('Edit');
    // The Reviewer starts fresh (its own conversation).
    const rev = runner.calls.find((x) => x.who === 'Reviewer')!;
    expect(rev.session!.id).not.toBe(lead[0].session!.id);
    expect(c.status).toBe('honey');
    expect(store.runs(c.id).map((r) => r.beeName).slice(0, 2)).toEqual(['Lead (Understand)', 'Lead (Plan)']);
  });

  it('a simple bug: Understand, Investigate, Code, then the Reviewer and Reporter (no Plan or test step)', async () => {
    const { queen, runner } = queenWith({
      'Lead:Understand': [{ status: 'done', extra: { kind: 'bug' } }],
      'Lead:Investigate': [{ status: 'done', body: fixBody, extra: { level: 'simple' } }]
    });
    const c0 = queen.addCell('p1', 'Reminder crashes', 'OverflowException', null);
    await settle(queen);
    expect(who(runner)).toEqual(['Lead:Understand', 'Lead:Investigate', 'Lead:Code', 'Reviewer', 'Reporter']);
    expect(runner.calls[2].prompt).toContain('you found the cause and the fix in the Investigate step');
    expect(store.cell(c0.id)!.status).toBe('honey');
  });

  it("the Reviewer's changes go back to the Lead's Code step, in the same conversation", async () => {
    const { queen, runner } = queenWith({
      'Lead:Understand': [{ status: 'done', extra: { kind: 'requirement' } }],
      Reviewer: [{ status: 'changes', body: 'Missing null check in A.cs line 12.' }, { status: 'done' }]
    });
    queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    expect(who(runner)).toEqual(['Lead:Understand', 'Lead:Plan', 'Lead:Code', 'Lead:Build and test', 'Reviewer', 'Lead:Code', 'Lead:Build and test', 'Reviewer', 'Reporter']);
    const back = runner.calls[5];
    expect(back.session!.resume).toBe(true);
    expect(back.prompt).toContain('Missing null check');
  });

  it('a task started before 0.8 (no way of working stored) keeps the separate bees; Separate mode works as before', async () => {
    const { queen, runner } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }] }, 'full', 'separate');
    queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    expect(who(runner)).toEqual(['Triage', 'Planner', 'Coder', 'Tester', 'Reviewer', 'Reporter']);
    const bees = store.bees();
    expect(lineFor({ isBug: false } as Cell, bees).map((b) => b.id)).toEqual(['triage', 'planner', 'coder', 'tester', 'reviewer', 'reporter']);
    // Choosing the Lead bee alone gives its steps.
    expect(lineFor({ isBug: false, beeIds: ['lead'] } as Cell, bees).map((b) => b.id)).toEqual(['lead-understand', 'lead-plan', 'lead-code', 'lead-test']);
  });

  it('your own bees run after the Lead, before the Reviewer; steps use the instructions of the bees they replace', () => {
    const bees = [...defaultBees(), { ...defaultBees()[0], id: 'sqlcheck', name: 'SQL check', order: 4.5, tools: ['read' as const] }];
    const line = lineFor({ isBug: false, beeMode: 'lead' } as Cell, bees).map((b) => b.id);
    expect(line).toEqual(['lead-understand', 'lead-plan', 'lead-code', 'lead-test', 'sqlcheck', 'reviewer', 'reporter']);
    const plan = leadSteps(bees).find((b) => b.id === 'lead-plan')!;
    expect(plan.instructions).toBe(bees.find((b) => b.id === 'planner')!.instructions);
    expect(plan.gate).toBe(true);
    // A rule for the Coder also applies to the Lead's Code step.
    const own = [{ id: 'r1', text: 'Keep the SQL header', scope: 'all' as const, projectIds: [], beeIds: ['coder'], enabled: true }];
    expect(rulesFor(project, own, ['lead-code', 'coder']).map((r) => r.id)).toContain('r1');
    expect(rulesFor(project, own, ['lead-plan', 'planner']).map((r) => r.id)).not.toContain('r1');
  });

  it('records how long each step waited for you', async () => {
    const { queen } = queenWith({ 'Lead:Understand': [{ status: 'done', extra: { kind: 'requirement' } }] }, 'manual');
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    expect(store.cell(c0.id)!.waitingSince).toBeTruthy();
    await new Promise((r) => setTimeout(r, 30));
    queen.approve(c0.id);
    const c = store.cell(c0.id)!;
    expect(c.waitingSince).toBeUndefined();
    expect(c.waitMs!['lead-understand']).toBeGreaterThanOrEqual(20);
  });
});

describe('bees know what they may do (change 1)', () => {
  it('reading bees are told they cannot change files; never to ask for other permissions; where extra files go', () => {
    const bees = defaultBees();
    const planner = bees.find((b) => b.id === 'planner')!;
    const coder = bees.find((b) => b.id === 'coder')!;
    const read = whatYouCanDo({ bee: planner, project, folder: 'D:\\Crew', taskDir: 'C:\\AutoHive\\cells\\c1' }).join('\n');
    expect(read).toContain('You cannot: change, create or delete any file');
    expect(read).toContain("Never ask the developer to change permissions, Claude Code's permission mode");
    expect(read).toContain('C:\\AutoHive\\cells\\c1');
    const edit = whatYouCanDo({ bee: coder, project, folder: 'D:\\Crew', taskDir: 'x' }).join('\n');
    expect(edit).toContain('change and create files in D:\\Crew');
    expect(edit).toContain('run these commands only: dotnet build ; dotnet test');
    expect(edit).toContain('"remove"');
    const cell = { id: 'c1', title: 'x', description: 'y', kind: 'Bug', humanNotes: [] } as unknown as Cell;
    expect(buildPrompt({ bee: planner, cell, project, stageNumber: 2, stageCount: 6, previous: [] })).toContain('## What you can do here');
  });

  it('a tool refused twice stops the task with a one-line reason', async () => {
    const { queen } = queenWith({ Triage: [{ status: 'done', result: { refused: { tool: 'Edit', detail: "Claude requested permissions to use Edit, but you haven't granted it yet." } } }] }, 'full', 'separate');
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    const c = store.cell(c0.id)!;
    expect(c.status).toBe('escalated');
    expect(c.stop).toEqual({ why: 'The Triage bee was refused Edit twice', action: 'retry' });
    expect(c.note).toContain('it can only read');
  });

  it('a read-only file stops with "Check out and retry" and the file', async () => {
    const { queen } = queenWith({ Coder: [{ status: 'done', result: { readOnly: [path.join(project.repoPath, 'Api', 'AllCSCController.cs')] } }] }, 'full', 'separate');
    const c0 = queen.addCell('p1', 'Task', 'x', null, 'Task', { beeIds: ['coder'] });
    await settle(queen);
    const c = store.cell(c0.id)!;
    expect(c.stop).toEqual({ why: 'AllCSCController.cs is read-only', action: 'checkout', files: [path.join('Api', 'AllCSCController.cs')] });
  });

  it('Send to the Coder: a change asked of a reading bee goes to the Coder with your words', async () => {
    const { queen, runner } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }] }, 'manual', 'separate');
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    expect(store.cell(c0.id)!.status).toBe('approval');
    queen.sendToCoder(c0.id, 'Add the MAOPX constant to AllCSCController.');
    await settle(queen);
    expect(who(runner)).toEqual(['Triage', 'Coder']);
    expect(runner.calls[1].prompt).toContain('Make this change: Add the MAOPX constant');
  });

  it('finds read-only files named in the plan', () => {
    const cellDir = path.join(dir, 'cell');
    fs.mkdirSync(cellDir);
    fs.mkdirSync(path.join(project.repoPath, 'Api'));
    const f = path.join(project.repoPath, 'Api', 'AllCSCController.cs');
    fs.writeFileSync(f, 'x');
    fs.writeFileSync(path.join(project.repoPath, 'Api', 'Other.cs'), 'y');
    fs.chmodSync(f, 0o444);
    fs.writeFileSync(path.join(cellDir, '02-planner.md'), 'Change `Api\\AllCSCController.cs` and Api/Other.cs; add Api/New.cs.');
    expect(readOnlyInPlan(cellDir, project.repoPath).map((x) => x.replace(/\\/g, '/'))).toEqual(['Api/AllCSCController.cs']);
  });
});

describe('sleep, restart and one-line reasons (changes 12 and 14)', () => {
  it('broken by sleep: Manual waits for Continue; the bee carries on in the same conversation and no try is used', async () => {
    const { queen, runner } = queenWith({ Triage: [{ status: 'done', result: { interrupted: true, isError: true } }, { status: 'done', extra: { kind: 'requirement' } }] }, 'manual', 'separate');
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    let c = store.cell(c0.id)!;
    expect(c.status).toBe('escalated');
    expect(c.stop).toEqual({ why: 'Interrupted when the PC slept', action: 'continue' });
    expect(c.retries).toBe(0);
    queen.retry(c0.id, '');
    await settle(queen);
    c = store.cell(c0.id)!;
    expect(runner.calls[1].session).toEqual({ id: runner.calls[0].session!.id, resume: true });
    expect(runner.calls[1].prompt).toContain('Your last turn broke off (the PC went to sleep)');
    expect(c.interrupted).toBeUndefined();
    expect(c.status).toBe('approval');
  });

  it('AutoHive closed mid-step: Semi/Full carries on by itself; Manual shows Continue', async () => {
    const { queen } = queenWith({}, 'full', 'separate');
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    const c = store.cell(c0.id)!;
    c.status = 'running';
    store.saveCell(c);
    queen.start(60_000);
    queen.stopTimer();
    expect(store.cell(c0.id)!.status === 'queued' || store.cell(c0.id)!.status === 'running').toBe(true);
    expect(store.cell(c0.id)!.interrupted).toBe('closed');

    const m = queenWith({}, 'manual', 'separate');
    const d0 = m.queen.addCell('p1', 'Task 2', 'x', null);
    const d = store.cell(d0.id)!;
    d.status = 'running';
    store.saveCell(d);
    for (const x of store.cells(['queued'])) {
      x.status = 'cancelled';
      store.saveCell(x);
    }
    m.queen.start(60_000);
    m.queen.stopTimer();
    const e = store.cell(d0.id)!;
    expect(e.status).toBe('escalated');
    expect(e.stop!.why).toMatch(/^Interrupted when AutoHive closed at /);
    expect(e.stop!.action).toBe('continue');
  });

  it('the usage limit and other stops get a short reason with their button', async () => {
    const { queen } = queenWith({ Triage: [{ status: 'done', extra: { kind: 'requirement' } }] }, 'full', 'separate');
    store.setConfig({ ...store.getConfig(), maxCostPerTaskUsd: 0.005 });
    const c0 = queen.addCell('p1', 'Task', 'x', null);
    await settle(queen);
    expect(store.cell(c0.id)!.stop).toEqual({ why: 'Usage limit reached ($0.01 of $0.01)', action: 'allowMore' });
    expect(shortReason('Claude Code is not signed in for AutoHive. Open Command Prompt and run it.')).toBe('Claude Code is not signed in for AutoHive.');
    expect(shortReason('x'.repeat(200)).length).toBeLessThanOrEqual(121);
  });

  it('the runner stops a bee refused the same tool twice, and sees read-only files', async () => {
    const fake = path.join(dir, 'claude-refused.js');
    const lines = [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'D:\\x\\A.cs' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: "Claude requested permissions to use Edit, but you haven't granted it yet." }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'D:\\x\\A.cs' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: "Claude requested permissions to use Edit, but you haven't granted it yet." }] } }
    ];
    fs.writeFileSync(fake, `#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on('end',()=>{${lines.map((l) => `console.log(${JSON.stringify(JSON.stringify(l))});`).join('')}setTimeout(()=>{},60000);});\n`);
    fs.chmodSync(fake, 0o755);
    const r = await new ClaudeRunner().run({
      claude: fake, cwd: dir, prompt: 'x', model: 'opus', allowedTools: ['Read'], addDirs: [], timeoutMs: 30_000, logFile: path.join(dir, 'log.jsonl'), signal: new AbortController().signal, onActivity: () => undefined
    });
    expect(r.refused?.tool).toBe('Edit');
    expect(r.timedOut).toBe(false);
    expect(isReadOnlyError("EPERM: operation not permitted, open 'D:\\x\\A.cs'")).toBe(true);
    expect(isRefusal('Permission to use Bash with command rm -rf x has been denied.')).toBe(true);
    expect(isRefusal('File not found')).toBe(false);
  });

  it('time asleep does not count towards the time limit; breaking during sleep is "interrupted"', async () => {
    const fake = path.join(dir, 'claude-slow.js');
    fs.writeFileSync(fake, `#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on('end',()=>setTimeout(()=>{console.log(JSON.stringify({type:'result',is_error:false,result:'ok',total_cost_usd:0}));},700));\n`);
    fs.chmodSync(fake, 0o755);
    const go = () =>
      new ClaudeRunner().run({
        claude: fake, cwd: dir, prompt: 'x', model: 'opus', allowedTools: [], addDirs: [], timeoutMs: 500, logFile: path.join(dir, 'log2.jsonl'), signal: new AbortController().signal, onActivity: () => undefined
      });
    // Awake the whole time: too slow for a 0.5 s limit.
    expect((await go()).timedOut).toBe(true);
    // Asleep for most of it: finishes fine.
    const p = go();
    noteSuspend();
    await new Promise((r) => setTimeout(r, 450));
    noteResume();
    const r = await p;
    expect(r.timedOut).toBe(false);
    expect(r.text).toBe('ok');
  });
});

describe('built-in rules can be edited and deleted (change 4)', () => {
  it('edited wording, deleted rules and restore', () => {
    const all = builtInRules({});
    expect(all.some((r) => r.id === 'builtin-dev')).toBe(true);
    const edited = builtInRules({ 'builtin-dev': { text: 'We fix everything in DEV.' }, 'builtin-mail': { deleted: true } });
    expect(edited.find((r) => r.id === 'builtin-dev')).toMatchObject({ text: 'We fix everything in DEV.', edited: true });
    expect(edited.some((r) => r.id === 'builtin-mail')).toBe(false);
    expect(rulesFor(project, [], undefined, { 'builtin-dev': { offFor: ['p1'] } }).some((r) => r.id === 'builtin-dev')).toBe(false);
  });
});

describe('autocorrect (change 5)', async () => {
  const { correction, editDistance, looksLikeCode, insideCode } = await import('../src/renderer/typing');
  const dict: Record<string, string[]> = { chnge: ['change', 'chine'], teh: ['the', 'ten'], recieve: ['receive'], Chnge: ['Change'], qwzx: ['quiz'] };
  const spell = { misspelled: (w: string) => w in dict, suggestions: (w: string) => dict[w] ?? [] };
  it('fixes small slips and keeps a capital', () => {
    expect(correction('please chnge', spell, new Set())).toEqual({ word: 'chnge', to: 'change' });
    expect(correction('teh', spell, new Set())).toEqual({ word: 'teh', to: 'the' });
    expect(correction('I recieve', spell, new Set())).toEqual({ word: 'recieve', to: 'receive' });
    expect(correction('Chnge', spell, new Set())).toEqual({ word: 'Chnge', to: 'Change' });
    expect(editDistance('teh', 'the')).toBe(1);
  });
  it('never touches code-like words, code, your words, or big changes', () => {
    for (const w of ['GetNotificationUser', 'CO_Users', 'MAOPX', 'UAT', 'v2', 'file.cs', 'D:\\x']) expect(looksLikeCode(w)).toBe(true);
    expect(correction('see `chnge', spell, new Set())).toBeNull();
    expect(correction('```sql\nchnge', spell, new Set())).toBeNull();
    expect(correction('chnge', spell, new Set(['chnge']))).toBeNull();
    expect(correction('qwzx', spell, new Set())).toBeNull(); // too far from "quiz"
    expect(correction('Api.chnge', spell, new Set())).toBeNull();
    expect(insideCode('a `b` c')).toBe(false);
  });
});
