import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultBees } from '../src/main/bees';
import { Hive } from '../src/main/hive';
import { SettingsStore } from '../src/main/settings';
import type { Store } from '../src/main/db';
import type { BeeRunOptions, BeeRunResult, BeeRunner } from '../src/main/runner';
import { normalizeProject } from '../src/shared/types';
import { buildPrompt, parseMockups, sealMockup, withoutBlocks } from '../src/main/bees';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};

type Act = { status?: string; body?: string; extra?: Record<string, unknown>; edit?: (cwd: string) => void; missing?: boolean };
/** A pretend Claude Code: answers by bee and step ("Lead:Plan", "Coder"), and may change files. */
class Runner implements BeeRunner {
  calls: { who: string; prompt: string; session?: { id: string; resume: boolean }; tools: string[] }[] = [];
  constructor(public script: Record<string, Act[]> = {}) {}
  async run(o: BeeRunOptions): Promise<BeeRunResult> {
    const m = /AutoHive: (\w+) bee(?:, step ([\w ]+?))?(?:,| \()/.exec(o.prompt);
    const who = m ? (m[2] ? `${m[1]}:${m[2]}` : m[1]) : /a question about task/.test(o.prompt) ? 'Ask' : '?';
    this.calls.push({ who, prompt: o.prompt, session: o.session, tools: o.allowedTools });
    const list = this.script[who] ?? [{}];
    const a = list.length > 1 ? list.shift()! : list[0];
    if (a.missing && o.session?.resume) return { text: 'No conversation found with session ID', isError: true, costUsd: 0, timedOut: false, stopped: false, sessionMissing: true };
    a.edit?.(o.cwd);
    const j = { status: a.status ?? 'done', summary: `${who} ${a.status ?? 'done'}`, ...(a.extra ?? {}) };
    return { text: `${a.body ?? `Work by ${who}.`}\nAUTOHIVE_RESULT ${JSON.stringify(j)}`, isError: false, costUsd: 0.01, timedOut: false, stopped: false };
  }
}

let hive: Hive;
let runner: Runner;
let folder: string;
let store: Store;

async function settle() {
  for (let i = 0; i < 400; i++) {
    await hive.queen.tick();
    await new Promise((r) => setTimeout(r, 15));
    if (hive.queen.runningCount === 0 && !hive.queen.isAsking(store.cells()[0]?.id ?? '') && store.cells(['running', 'queued']).length === 0) return;
  }
  throw new Error('did not settle');
}

const profile = () => path.join(folder, 'src', 'Profile.cs');

async function setup(script: Record<string, Act[]>, beeMode: 'lead' | 'separate' = 'lead', mode: 'manual' | 'semi' | 'full' = 'full') {
  const ws = tmp('ws9-');
  fs.mkdirSync(path.join(ws, '$tf'));
  folder = path.join(ws, 'Crew', 'DEV');
  write(path.join(folder, 'src', 'Profile.cs'), 'class Profile {\n  string Name(string name) {\n    return name;\n  }\n}\n');
  write(path.join(folder, 'Crew.sln'), '');
  write(path.join(folder, 'Web', 'web.config'), '<configuration><appSettings><add key="ReminderIntervalMinutes" value="30"/><add key="PAL_BaseUrl" value="http://dev-pal/api"/><add key="SmtpPassword" value="devpass"/></appSettings><connectionStrings><add name="Main" connectionString="Server=DEVSQL;Database=Crew;User Id=sa;Password=x1"/></connectionStrings></configuration>');
  runner = new Runner(script);
  hive = new Hive({
    settings: new SettingsStore(tmp('prof9-'), tmp('exe9-')),
    runner,
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
    onChange: () => undefined,
    onMoveProgress: () => undefined,
    version: '0.9.0'
  });
  await hive.setupDataFolder(path.join(tmp('data9-'), 'Hive'), 'profile');
  hive.queen.stopTimer();
  store = (hive as unknown as { store: Store }).store;
  for (const b of defaultBees()) store.saveBee(b);
  await hive.saveProject(normalizeProject({ id: 'crew', name: 'Crew', repoPath: folder, pickUpMode: 'manual', workMode: 'direct' }));
  store.setConfig({ ...store.getConfig(), mode, paused: false, beeMode, maxParallel: 1 });
}


describe('remove, restore and delete at every stage (5)', () => {
  it('a waiting task is removed and restored exactly where it was', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    expect(store.cell(id)!.status).toBe('approval');
    await hive.removeCell(id);
    expect(store.cell(id)!.status).toBe('cancelled');
    expect(store.cell(id)!.removedFrom!.status).toBe('approval');
    hive.restoreCell(id);
    const c = store.cell(id)!;
    expect(c.status).toBe('approval');
    expect(c.removedFrom).toBeUndefined();
    expect(c.note).toBeTruthy();
  });

  it('a working task is stopped, keeps its conversation, and continues after Restore without using a try', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'full');
    // A bee that takes a while.
    const slow = runner.run.bind(runner);
    runner.run = async (o) => {
      if (/step Plan/.test(o.prompt) && !o.session?.resume) await new Promise((r) => setTimeout(r, 400));
      return slow(o);
    };
    const id = await hive.newCell('crew', 'Names', 'x', null, { beeIds: ['planner', 'coder'] });
    void hive.queen.tick();
    for (let i = 0; i < 50 && !hive.queen.isActive(id); i++) await new Promise((r) => setTimeout(r, 10));
    await hive.removeCell(id);
    const c = store.cell(id)!;
    expect(c.status).toBe('cancelled');
    expect(c.removedFrom!.status).toBe('queued');
    hive.restoreCell(id);
    expect(store.cell(id)!.status).toBe('queued');
    expect(store.cell(id)!.retries).toBe(0);
  });

  it('a finished task is only taken off the Hive page', async () => {
    await setup({});
    const id = await hive.newCell('crew', 'Plan it', 'x', null, { beeIds: ['planner'] });
    await settle();
    await hive.queen.markMerged(id);
    await hive.removeCell(id);
    expect(store.cell(id)).toMatchObject({ status: 'merged', hidden: true });
    hive.restoreCell(id);
    expect(store.cell(id)!.hidden).toBeUndefined();
  });

  it('Delete waits for the undo time; Undo puts it back; then it is gone with its files', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    await hive.deleteCell(id, false, 60_000);
    expect(store.cell(id)!.deleteAt).toBeTruthy();
    hive.undoDelete(id);
    expect(store.cell(id)!.status).toBe('approval');
    expect(store.cell(id)!.deleteAt).toBeUndefined();
    await hive.deleteCell(id, false, 60_000);
    const dir = path.join(store.dir, 'cells', id);
    expect(fs.existsSync(dir)).toBe(true);
    hive.queen.housekeeping(Date.now() + 61_000);
    await new Promise((r) => setTimeout(r, 100));
    expect(store.cell(id)).toBeNull();
    expect(store.runs(id)).toHaveLength(0);
    expect(fs.existsSync(dir)).toBe(false);
    // The project folder is never touched.
    expect(fs.existsSync(profile())).toBe(true);
  });
});

describe('postpone (6)', () => {
  it('a waiting task is postponed, leaves the queue, and comes back at its time', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    const until = new Date(Date.now() + 3600_000).toISOString();
    await hive.postpone(id, until, 'waiting for the DB team');
    expect(store.cell(id)!.later).toMatchObject({ until, note: 'waiting for the DB team' });
    expect(store.cell(id)!.status).toBe('approval');
    expect(hive.standup()).toContain('Later:\n- Names (until');
    hive.queen.housekeeping(Date.now() + 3601_000);
    expect(store.cell(id)!.later).toBeUndefined();
    await expect(hive.postpone(id, new Date(Date.now() - 1000).toISOString(), '')).rejects.toThrow(/future/);
  });

  it('a queued task does not start while postponed; Bring back now starts it', async () => {
    await setup({});
    const id = await hive.newCell('crew', 'Plan it', 'x', null, { beeIds: ['planner'] });
    await hive.postpone(id, null, '');
    await hive.queen.tick();
    await new Promise((r) => setTimeout(r, 50));
    expect(runner.calls).toHaveLength(0);
    hive.bringBack(id);
    await settle();
    expect(runner.calls.map((c) => c.who)).toEqual(['Lead:Plan']);
  });

  it('"let it finish this step first": the bee finishes, then the task waits', async () => {
    await setup({}, 'lead', 'full');
    const slow = runner.run.bind(runner);
    runner.run = async (o) => {
      if (/step Plan/.test(o.prompt)) await new Promise((r) => setTimeout(r, 300));
      return slow(o);
    };
    const id = await hive.newCell('crew', 'Plan then code', 'x', null, { beeIds: ['planner', 'coder'] });
    void hive.queen.tick();
    for (let i = 0; i < 50 && !hive.queen.isActive(id); i++) await new Promise((r) => setTimeout(r, 10));
    await hive.postpone(id, null, 'after the release', true);
    for (let i = 0; i < 100 && hive.queen.isActive(id); i++) await new Promise((r) => setTimeout(r, 20));
    const c = store.cell(id)!;
    expect(runner.calls.map((x) => x.who)).toEqual(['Lead:Plan']);
    expect(c.later?.note).toBe('after the release');
    expect(c.stageIndex).toBe(1);
  });
});

describe('answers: chat updates, short first, sketches (1-4, 8)', () => {
  it('a chat reply with a new plan replaces the answer and is marked updated; an explanation is not', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    hive.queen.approve(id);
    await settle(); // waits after Plan
    runner.script['Lead:Plan'] = [{ body: 'No, saved figures are kept.' }, { body: '## Plan\nUse the popup Apply.' }];
    hive.queen.chat(id, 'Will it overwrite saved figures?');
    await settle();
    hive.queen.chat(id, 'Please update the plan with what we agreed.');
    await settle();
    const chats = store.runs(id).filter((r) => r.beeId === 'lead-plan');
    expect(chats.at(-2)).toMatchObject({ chat: true });
    expect(chats.at(-1)!.updated).toBe(true);
    expect(chats.at(-1)!.chat).toBeUndefined();
    expect(runner.calls.at(-1)!.prompt).toContain('starting with its usual heading (## Plan');
  });

  it('the bees are told: reuse first, simplest first, short answer with Details, file paths, sketches', () => {
    const p = buildPrompt({
      bee: defaultBees().find((b) => b.id === 'planner')!,
      cell: { id: 'c', title: 't', description: 'd', humanNotes: [], kind: 'Bug' } as never,
      project: normalizeProject({ id: 'p', name: 'P', repoPath: '/x' }),
      stageNumber: 1,
      stageCount: 3,
      previous: [],
      folder: '/x'
    } as never);
    expect(p).toContain('Reuse before building');
    expect(p).toContain('simplest approach that works first');
    expect(p).toContain('"## Details"');
    expect(p).toContain('list every file with its path from the project root');
    expect(p).toContain('```autohive-mockup name="short-name"');
  });

  it('sketches are read from the answer, kept out of the text, and sealed against the network', () => {
    const text = 'Here is the banner.\n```autohive-mockup name="banner"\n<html><head><script>fetch("https://x")</script></head><body>Hi</body></html>\n```\nDone.';
    const m = parseMockups(text);
    expect(m).toEqual([{ name: 'banner', html: '<html><head><script>fetch("https://x")</script></head><body>Hi</body></html>' }]);
    expect(withoutBlocks(text)).toBe('Here is the banner.\n\nDone.');
    const sealed = sealMockup(m[0].html);
    expect(sealed.indexOf("default-src 'none'")).toBeLessThan(sealed.indexOf('<script>'));
    expect(sealed.startsWith('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')).toBe(true);
  });

  it('the Inbox knows a task is with the bees after your reply, until it needs you again', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    hive.queen.approve(id);
    expect(store.cell(id)!.withBees).toBeTruthy();
    await settle();
    expect(store.cell(id)!.status).toBe('approval');
    expect(store.cell(id)!.withBees).toBeUndefined();
  });
});

describe('use this version, stop, with the bees (7, 8)', () => {
  it('Use this version makes the earlier answer the answer again; both stay readable', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    hive.queen.approve(id);
    runner.script['Lead:Plan'] = [{ body: '## Plan\nFirst plan.' }, { body: '## Plan\nSecond plan.' }];
    await settle();
    hive.queen.chat(id, 'Please update the plan with what we agreed.');
    expect(store.cell(id)!.withBees).toBeTruthy();
    await settle();
    const plans = () => store.runs(id).filter((r) => r.beeId === 'lead-plan' && !r.chat);
    const [first, second] = plans();
    expect(second.updated).toBe(true);
    hive.useVersion(id, first.id);
    const third = plans().at(-1)!;
    expect(third.restoredFrom).toBe(first.id);
    expect(fs.readFileSync(third.outputFile!, 'utf8')).toContain('First plan.');
    expect(fs.readFileSync(second.outputFile!, 'utf8')).toContain('Second plan.');
    const stage = fs.readdirSync(path.join(store.dir, 'cells', id)).find((f) => /^\d\d-lead-plan\.md$/.test(f))!;
    expect(fs.readFileSync(path.join(store.dir, 'cells', id, stage), 'utf8')).toContain('First plan.');
    expect(store.cell(id)!.humanNotes.at(-1)).toMatch(/went back to the earlier version/);
    expect(() => hive.useVersion(id, 'nope')).toThrow(/no longer there/);
  });

  it('Stop: the bee stops and the task waits for you; Continue carries on without using a try', async () => {
    await setup({}, 'lead', 'full');
    const slow = runner.run.bind(runner);
    runner.run = async (o) => {
      if (/step Plan/.test(o.prompt)) await new Promise((r) => setTimeout(r, 300));
      return slow(o);
    };
    const id = await hive.newCell('crew', 'Plan then code', 'x', null, { beeIds: ['planner', 'coder'] });
    void hive.queen.tick();
    for (let i = 0; i < 50 && !hive.queen.isActive(id); i++) await new Promise((r) => setTimeout(r, 10));
    await hive.stopTask(id);
    const c = store.cell(id)!;
    expect(c.status).toBe('escalated');
    expect(c.note).toBe('You stopped the bee.');
    expect(c.interrupted).toBe('closed');
    expect(c.retries).toBe(0);
    await expect(hive.stopTask(id)).rejects.toThrow(/No bee is working/);
  });
});

describe('the usage limit holds inside a step (0.10.2)', () => {
  it('the runner stops a bee the moment its estimated usage reaches the limit, and counts that usage', async () => {
    const dir = tmp('cost-');
    const fake = path.join(dir, 'claude-costly.js');
    const msg = (id: string, out: number) => ({ type: 'assistant', message: { id, usage: { input_tokens: 2000, cache_read_input_tokens: 100000, output_tokens: out }, content: [{ type: 'tool_use', id: `t${id}`, name: 'Read', input: { file_path: 'A.cs' } }] } });
    // The same message twice (Claude Code sends one line per part): counted once.
    const lines = [msg('a', 1000), msg('a', 1000), msg('b', 20000), msg('c', 20000), { type: 'result', is_error: false, result: 'done', total_cost_usd: 9 }];
    fs.writeFileSync(fake, `#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on('end',()=>{const l=${JSON.stringify(lines.map((x) => JSON.stringify(x)))};let i=0;const t=setInterval(()=>{if(i<l.length)console.log(l[i++]);else clearInterval(t);},60);});\n`);
    fs.chmodSync(fake, 0o755);
    const { ClaudeRunner, estimateUsd, BASE_PRICES } = await import('../src/main/runner');
    const r = await new ClaudeRunner().run({
      claude: fake, cwd: dir, prompt: 'x', model: 'opus', allowedTools: ['Read'], addDirs: [], timeoutMs: 30_000, logFile: path.join(dir, 'log.jsonl'), signal: new AbortController().signal, onActivity: () => undefined,
      maxCostUsd: 1, price: BASE_PRICES.opus
    });
    expect(r.overBudget).toBe(true);
    expect(r.interrupted).toBeUndefined();
    // Message a ($0.25) and b ($1.75): stopped after b, before c and long before the $9 total.
    const ab = estimateUsd([msg('a', 1000).message.usage, msg('b', 20000).message.usage], BASE_PRICES.opus);
    expect(r.costUsd).toBeCloseTo(ab, 5);
    expect(r.costUsd).toBeLessThan(3);
  });

  it('a step that reaches the limit stops there; Allow more carries on in the same step and conversation', async () => {
    await setup({}, 'lead', 'full');
    store.setConfig({ ...store.getConfig(), maxCostPerTaskUsd: 3 });
    const seen: (number | undefined)[] = [];
    const real = runner.run.bind(runner);
    let first = true;
    runner.run = async (o) => {
      seen.push(o.maxCostUsd);
      if (first && /step Plan/.test(o.prompt)) {
        first = false;
        return { text: '', isError: true, costUsd: 3.1, timedOut: false, stopped: false, overBudget: true };
      }
      return real(o);
    };
    const id = await hive.newCell('crew', 'Analyse the whole project', 'x', null, { beeIds: ['planner', 'coder'] });
    await settle();
    let c = store.cell(id)!;
    expect(seen[0]).toBeCloseTo(3, 5);
    expect(c.status).toBe('escalated');
    expect(c.stop).toEqual({ why: 'Usage limit reached ($3.10 of $3.00)', action: 'allowMore' });
    expect(c.note).toMatch(/stopped in the middle of its step/);
    expect(c.interrupted).toBe('closed');
    expect(c.stageIndex).toBe(0);
    expect(c.costUsd).toBeCloseTo(3.1, 5);
    const stopped = store.runs(id).find((r) => r.beeId === 'lead-plan')!;
    expect(stopped.outcome).toBe('stopped');
    expect(fs.existsSync(stopped.outputFile!)).toBe(false);
    hive.queen.allowMoreCost(id);
    await settle();
    c = store.cell(id)!;
    expect(seen[1]).toBeCloseTo(3, 5); // $6.10 allowed, $3.10 used
    expect(runner.calls.at(-2)!.session?.resume).toBe(true);
    // It went on to the Code step (which stops for another reason here: the pretend Coder changes nothing).
    expect(seen).toHaveLength(3);
    expect(c.stop?.why ?? '').not.toMatch(/Usage limit/);
  });

  it('the daily limit also stops a running step', async () => {
    await setup({}, 'lead', 'full');
    store.setConfig({ ...store.getConfig(), maxCostPerTaskUsd: null, maxCostPerDayUsd: 5 });
    runner.run = async (o) => {
      expect(o.maxCostUsd).toBeCloseTo(5, 5);
      return { text: '', isError: true, costUsd: 5.02, timedOut: false, stopped: false, overBudget: true };
    };
    const id = await hive.newCell('crew', 'Plan it', 'x', null, { beeIds: ['planner'] });
    await settle();
    expect(store.cell(id)!.stop?.why).toMatch(/^Daily usage limit reached/);
  });
});
