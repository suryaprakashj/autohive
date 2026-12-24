import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultBees } from '../src/main/bees';
import { Hive } from '../src/main/hive';
import { SettingsStore } from '../src/main/settings';
import type { Store } from '../src/main/db';
import type { BeeRunOptions, BeeRunResult, BeeRunner } from '../src/main/runner';
import { scanLog, looksLikeLog } from '../src/main/logscan';
import { compareFlat, envFromName, flattenJson, flattenXml } from '../src/main/configdiff';
import { applySetup, previewSetup, readSetup } from '../src/main/setupfile';
import { copySession, restoreSession } from '../src/main/sessions';
import { estimate, lineKey } from '../src/renderer/api';
import { DEFAULT_CONFIG, lineFor, normalizeProject, type Cell, type Run } from '../src/shared/types';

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
const who = () => runner.calls.map((c) => c.who);

async function settle() {
  for (let i = 0; i < 400; i++) {
    await hive.queen.tick();
    await new Promise((r) => setTimeout(r, 15));
    if (hive.queen.runningCount === 0 && !hive.queen.isAsking(store.cells()[0]?.id ?? '') && store.cells(['running', 'queued']).length === 0) return;
  }
  throw new Error('did not settle');
}

const profile = () => path.join(folder, 'src', 'Profile.cs');
const trim = (cwd: string) => fs.writeFileSync(path.join(cwd, 'src', 'Profile.cs'), fs.readFileSync(path.join(cwd, 'src', 'Profile.cs'), 'utf8').replace('return name;', 'return name.Trim();'));
const upper = (cwd: string) => fs.writeFileSync(path.join(cwd, 'src', 'Profile.cs'), fs.readFileSync(path.join(cwd, 'src', 'Profile.cs'), 'utf8').replace('return name;', 'return name.ToUpper();'));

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

describe('choose bees (1) and give to another bee (2)', () => {
  it('Plan then code in Lead mode: one conversation, Planner and Coder as the Lead steps, then honey', async () => {
    await setup({});
    const id = await hive.newCell('crew', 'Trim names', 'x', null, { beeIds: ['coder', 'planner'] });
    runner.script['Lead:Code'] = [{ edit: trim }];
    await settle();
    expect(store.cell(id)!.beeIds).toEqual(['planner', 'coder']); // in working order
    expect(who()).toEqual(['Lead:Plan', 'Lead:Code']);
    expect(runner.calls[1].session).toEqual({ id: runner.calls[0].session!.id, resume: true });
    expect(store.cell(id)!.status).toBe('honey');
    expect(fs.readFileSync(profile(), 'utf8')).toContain('Trim()');
  });

  it('separate mode keeps each chosen bee in its own conversation', async () => {
    await setup({}, 'separate');
    await hive.newCell('crew', 'Plan it', 'x', null, { beeIds: ['planner', 'coder'] });
    runner.script.Coder = [{ edit: trim }];
    await settle();
    expect(who()).toEqual(['Planner', 'Coder']);
    expect(runner.calls[1].session!.resume).toBe(false);
  });

  it('Plan only, then Give to Coder: same task, same conversation, the plan carried on', async () => {
    await setup({ 'Lead:Code': [{ edit: trim }] });
    const id = await hive.newCell('crew', 'Plan it', 'x', null, { beeIds: ['planner'] });
    await settle();
    let c = store.cell(id)!;
    expect(c.status).toBe('honey');
    expect(c.note).toContain('Nothing in your code changed');
    hive.giveTo(id, 'coder', 'use option 2');
    await settle();
    c = store.cell(id)!;
    expect(who()).toEqual(['Lead:Plan', 'Lead:Code']);
    expect(runner.calls[1].session!.resume).toBe(true);
    expect(runner.calls[1].prompt).toContain('use option 2');
    expect(runner.calls[1].prompt).toContain('## Next step: Code');
    expect(c.status).toBe('honey');
    expect(c.beeIds).toEqual(['lead-plan', 'coder']);
    expect(fs.readFileSync(profile(), 'utf8')).toContain('Trim()');
    expect(() => hive.giveTo(id, 'nobody', '')).toThrow(/switched off/);
  });

  it('a finished task carries on as a follow-up task with the same conversation and the earlier answers', async () => {
    await setup({});
    const id = await hive.newCell('crew', 'Plan it', 'x', null, { beeIds: ['planner'] });
    await settle();
    await hive.queen.markMerged(id);
    const f = hive.giveTo(id, 'coder', 'go ahead');
    runner.script['Lead:Code'] = [{ edit: trim }];
    await settle();
    const fc = store.cell(f)!;
    expect(f).not.toBe(id);
    expect(fc.followOf).toBe(id);
    const code = runner.calls.at(-1)!;
    expect(code.who).toBe('Lead:Code');
    expect(code.session).toEqual({ id: runner.calls[0].session!.id, resume: true });
    expect(code.prompt).toMatch(/earlier-01-lead-plan\.md/);
    expect(fc.status).toBe('honey');
  });

  it('a Plan only task does not wait for the project folder another task is using', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const a = await hive.newCell('crew', 'First', 'x', null);
    await settle(); // waits after Understand
    const b = await hive.newCell('crew', 'Second, plan only', 'x', null, { beeIds: ['planner'] });
    await settle();
    expect(store.cell(b)!.status).toBe('approval');
    expect(store.cell(a)!.status).toBe('approval');
  });

  it('lineFor: chosen ids keep their order; Lead step ids work in both modes', () => {
    const bees = defaultBees();
    expect(lineFor({ beeIds: ['planner', 'coder'], isBug: null, beeMode: 'lead' }, bees).map((b) => b.id)).toEqual(['lead-plan', 'lead-code']);
    expect(lineFor({ beeIds: ['planner', 'coder'], isBug: null, beeMode: 'separate' }, bees).map((b) => b.id)).toEqual(['planner', 'coder']);
    expect(lineFor({ beeIds: ['lead-plan', 'reviewer', 'coder'], isBug: null, beeMode: 'separate' }, bees).map((b) => b.id)).toEqual(['lead-plan', 'reviewer', 'coder']);
    expect(lineFor({ beeIds: ['reviewer'], isBug: null, beeMode: 'lead' }, bees).map((b) => b.id)).toEqual(['reviewer']);
  });

  it('pick-up and From Boards use the chosen bees; the estimate needs three similar tasks', () => {
    expect(lineKey({ beeIds: ['lead-plan', 'coder'] })).toBe('planner+coder');
    expect(lineKey({ beeMode: 'lead' })).toBe('all:lead');
    const mk = (i: number, ms: number, cost: number): [Cell, Run] => {
      const c = { id: `c${i}`, projectId: 'p', status: 'merged', beeIds: ['planner'], costUsd: cost } as unknown as Cell;
      const r = { id: `r${i}`, cellId: c.id, beeId: 'planner', startedAt: new Date(0).toISOString(), endedAt: new Date(ms).toISOString() } as Run;
      return [c, r];
    };
    const two = [mk(1, 300_000, 0.4), mk(2, 420_000, 0.6)];
    expect(estimate(two.map((x) => x[0]), two.map((x) => x[1]), 'p', 'planner')).toBeNull();
    const four = [...two, mk(3, 360_000, 0.5), mk(4, 540_000, 0.9)];
    const e = estimate(four.map((x) => x[0]), four.map((x) => x[1]), 'p', 'planner')!;
    expect(e.n).toBe(4);
    expect(e.low).toBeLessThanOrEqual(e.high);
    expect(e.cost).toBeGreaterThan(0.4);
  });
});

describe('edit and resend (4), redo a step (5), rule offer (16)', () => {
  it('editing a chat message: the reply is removed, its file change undone, and the bee answers the new text', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }] }, 'lead', 'manual');
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle(); // waits after Understand (Manual)
    // In the chat, the Lead (at its Understand step) answers; then we pretend a Code-like change happened in the same turn.
    runner.script['Lead:Understand'] = [{ body: 'Answer 1', edit: upper }, { body: 'Answer 2' }];
    hive.queen.chat(id, 'Why the users table?');
    await settle();
    let c = store.cell(id)!;
    expect(c.thread!.at(-1)!.text).toContain('Answer 1');
    const msg = c.thread!.find((m) => m.from === 'you')!;
    expect(msg.via).toBe('chat');
    const impact = await hive.editImpact(id, msg.id);
    expect(impact).toMatchObject({ ok: true, replies: 1 });
    await hive.editMessage(id, msg.id, 'Why the crew table?');
    await settle();
    c = store.cell(id)!;
    const mine = c.thread!.filter((m) => m.from === 'you');
    expect(mine).toHaveLength(1);
    expect(mine[0].text).toBe('Why the crew table?');
    expect(mine[0].earlier![0].text).toBe('Why the users table?');
    expect(c.thread!.at(-1)!.text).toContain('Answer 2');
    expect(c.thread!.some((m) => m.text.includes('Answer 1'))).toBe(false);
    expect(c.status).toBe('approval'); // waits as before
    expect(store.runs(id).filter((r) => r.dropped)).toHaveLength(1);
    // No copy of the conversation on this machine: the bee is told the old message no longer counts.
    expect(runner.calls.at(-1)!.prompt).toContain('Ignore what they wrote before');
  });

  it('a message from an earlier step cannot be edited', async () => {
    await setup({ 'Lead:Understand': [{ status: 'question', extra: { kind: 'requirement', question: 'Which screen?' } }, { extra: { kind: 'requirement' } }] });
    const id = await hive.newCell('crew', 'Names', 'x', null);
    runner.script['Lead:Code'] = [{ edit: trim }];
    await settle();
    hive.queen.answer(id, 'The crew list');
    await settle();
    const msg = store.cell(id)!.thread!.find((m) => m.from === 'you')!;
    expect(msg.via).toBe('answer');
    const impact = await hive.editImpact(id, msg.id);
    expect(impact.ok).toBe(false);
  });

  it('redo the Plan step with a note: Code is set aside and its change put back, the rule is offered', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }], 'Lead:Code': [{ edit: upper }, { edit: trim }] });
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    expect(fs.readFileSync(profile(), 'utf8')).toContain('ToUpper()');
    const imp = await hive.redoImpact(id, 'lead-plan');
    expect(imp.ok).toBe(true);
    expect(imp.steps).toEqual(expect.arrayContaining(['Plan', 'Code']));
    expect(imp.files).toBe(1);
    const before = runner.calls.length;
    await hive.redoStep(id, 'lead-plan', "don't touch the SP, fix it in the service");
    // Its change is put back straight away.
    expect(fs.readFileSync(profile(), 'utf8')).toContain('return name;');
    await settle();
    const c = store.cell(id)!;
    expect(who().slice(before)).toEqual(['Lead:Plan', 'Lead:Code', 'Lead:Build and test', 'Reviewer', 'Reporter']);
    expect(runner.calls[before].prompt).toContain("don't touch the SP");
    expect(fs.readFileSync(profile(), 'utf8')).toContain('Trim()');
    expect(c.status).toBe('honey');
    expect(c.ruleOffer).toMatchObject({ beeId: 'planner', beeName: 'Planner' });
    hive.dismissRuleOffer(id);
    expect(store.cell(id)!.ruleOffer).toBeUndefined();
    expect(store.runs(id).filter((r) => r.dropped).length).toBeGreaterThanOrEqual(5);
  });

  it('a conversation copy is taken back as a new conversation that remembers only up to then', () => {
    const cfg = tmp('claudecfg-');
    const env = { CLAUDE_CONFIG_DIR: cfg } as NodeJS.ProcessEnv;
    const proj = path.join(cfg, 'projects', 'C--Work-Crew');
    const id = '11111111-2222-3333-4444-555555555555';
    write(path.join(proj, `${id}.jsonl`), `{"sessionId":"${id}","type":"user","text":"first"}\n`);
    const copy = path.join(tmp('copies-'), 'r1.jsonl');
    expect(copySession(id, copy, env)).toBe(true);
    fs.appendFileSync(path.join(proj, `${id}.jsonl`), `{"sessionId":"${id}","type":"user","text":"later"}\n`);
    const id2 = '99999999-2222-3333-4444-555555555555';
    expect(restoreSession(copy, id, id2)).toBe(true);
    const back = fs.readFileSync(path.join(proj, `${id2}.jsonl`), 'utf8');
    expect(back).toContain(id2);
    expect(back).not.toContain(id);
    expect(back).not.toContain('later');
    expect(copySession('aaaaaaaa-0000-0000-0000-000000000000', copy, env)).toBe(false);
  });
});

describe('ask a finished task (8) and Why? on a change (17)', () => {
  it('the bee answers from its own conversation, read-only; the answer is kept with the task', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }], 'Lead:Code': [{ edit: trim }], Ask: [{ body: 'Because names come from Excel with spaces.' }] });
    const id = await hive.newCell('crew', 'Names', 'x', null);
    await settle();
    await hive.queen.markMerged(id);
    hive.askAbout(id, 'Why did you trim here?', { file: 'src/Profile.cs', line: 3, hunk: '-    return name;\n+    return name.Trim();' });
    await settle();
    const c = store.cell(id)!;
    expect(c.asks![0]).toMatchObject({ status: 'done', bee: 'Lead bee', about: { file: 'src/Profile.cs', line: 3 } });
    expect(c.asks![0].a).toContain('Excel with spaces');
    const ask = runner.calls.at(-1)!;
    expect(ask.who).toBe('Ask');
    expect(ask.session!.resume).toBe(true);
    expect(ask.tools.some((t) => /^(Edit|Write)/.test(t))).toBe(false);
    expect(ask.prompt).toContain('return name.Trim();');
    // Not a step of the task.
    expect(hive.cellSteps(id).some((s) => s.beeId === 'ask')).toBe(false);
  });

  it('when the conversation is gone it answers from the saved answers, and says so', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }], Ask: [{ missing: true }] });
    const id = await hive.newCell('crew', 'Names', 'x', null, { beeIds: ['planner'] });
    await settle();
    hive.askAbout(id, 'What did you plan?');
    await settle();
    const a = store.cell(id)!.asks![0];
    expect(a.fromSaved).toBe(true);
    expect(runner.calls.at(-1)!.prompt).toContain('What the bees saved');
  });
});

describe('check-in comment (10), stand-up (11)', () => {
  it('the check-in comment has the work item, the summary and the files; the project format wins', async () => {
    await setup({ 'Lead:Understand': [{ extra: { kind: 'requirement' } }], 'Lead:Code': [{ edit: trim }] });
    const id = await hive.newCell('crew', 'Reminder mail crash', 'x', null);
    await settle();
    const c = store.cell(id)!;
    store.saveCell({ ...c, workItemId: 226310 });
    expect(await hive.checkinComment(id)).toBe('#226310 Reminder mail crash: Reporter done (Profile.cs)');
    await hive.saveProject({ ...store.projects()[0], checkinFormat: '{id}: {summary}' });
    expect(await hive.checkinComment(id)).toBe('226310: Reporter done');
  });

  it('the stand-up covers the last working day (Monday covers Friday), today, and what you wait on', async () => {
    await setup({});
    const id = await hive.newCell('crew', 'Due date reminder shows the wrong date', 'x', null);
    const c = store.cell(id)!;
    const friday = '2026-12-18T10:00:00.000Z';
    store.saveCell({ ...c, status: 'merged', isBug: true, workItemId: 226400, finishedAt: friday, startedAt: friday });
    store.saveRun({ id: 'rx', cellId: id, beeId: 'lead-code', beeName: 'Lead (Code)', startedAt: friday, endedAt: friday, costUsd: 0, logFile: '' });
    const open = await hive.newCell('crew', 'GetNotificationUser times out', 'x', null);
    store.saveCell({ ...store.cell(open)!, status: 'question', workItemId: 225799 });
    const note = hive.standup(new Date('2026-12-21T09:00:00'));
    expect(note).toMatch(/^Friday:\n- #226400 fixed Due date reminder/);
    expect(note).toContain('Today:\n- #225799 GetNotificationUser times out (answer the bees)');
  });
});

describe('logs (12) and configs (14)', () => {
  const log = [
    '2026-12-20 10:41:02,113 INFO  ReminderService - Starting run',
    '2026-12-20 10:42:17,551 ERROR ReminderService - Reminder run failed',
    'System.OverflowException: Value was either too large or too small for an Int32.',
    '   at System.Number.ThrowOverflowException(TypeCode type)',
    '   at Contoso.MS.TASKS.Reminders.ReminderService.Interval(String raw) in C:\\src\\ReminderService.cs:line 356',
    '   at Contoso.MS.TASKS.Reminders.ReminderService.Run() in C:\\src\\ReminderService.cs:line 120',
    '',
    '2026-12-20 10:50:00,001 INFO  ErrorCount=0',
    '2026-12-20 11:02:17,551 ERROR ReminderService - Reminder run failed',
    'System.OverflowException: Value was either too large or too small for an Int32.',
    '   at Contoso.MS.TASKS.Reminders.ReminderService.Interval(String raw) in C:\\src\\ReminderService.cs:line 356',
    '2026-12-20 11:05:00,000 ERROR NotificationClient - POST http://tasktrack/api/notify?x=1 responded 503',
    '2026-12-20 11:06:00,000 WARN  Slow query 9s'
  ].join('\n');

  it('finds the exceptions, groups them by place, and puts the ones near the given time first', async () => {
    const f = path.join(tmp('log-'), 'TaskTrack.log');
    fs.writeFileSync(f, log);
    const s = await scanLog(f, { near: '11:34' });
    expect(s.summary).toBe('3 errors of 2 kinds, first at 10:42:17: OverflowException in ReminderService');
    const ov = s.groups.find((g) => g.type === 'OverflowException')!;
    expect(ov).toMatchObject({ place: 'ReminderService', count: 2, first: '10:42:17', last: '11:02:17', line: 2 });
    expect(ov.sample).toContain('line 356');
    expect(s.groups[0].type).toBe('HTTP 503');
    expect(s.groups[0].near).toBe(true);
    expect(looksLikeLog('trace.txt', log)).toBe(true);
    // SQL Server's error code before the colon, and Dapper frames skipped for the place.
    const sql = path.join(tmp('log2-'), 'a.log');
    fs.writeFileSync(sql, ['2026-12-21 00:31:29,877 ERROR EmailNotificationService - GetNotificationUser failed', 'System.Data.SqlClient.SqlException (0x80131904): Execution Timeout Expired.', '   at System.Data.SqlClient.SqlConnection.OnError(SqlException exception, Action`1 wrap)', '   at Dapper.SqlMapper.QueryImpl[T](IDbConnection cnn)', '   at Contoso.TaskTrack.Repository.NotificationRepository.GetNotificationUser() in D:\\x.cs:line 41'].join('\n'));
    expect((await scanLog(sql)).summary).toBe('1 error, first at 00:31:29: SqlException in NotificationRepository');
    expect(looksLikeLog('notes.txt', 'Hello\nworld')).toBe(false);
  });

  it('attaching a log writes the errors file the bees read first', async () => {
    await setup({});
    const id = await hive.newCell('crew', 'Reminder crash', 'x', null);
    await hive.addAttachments(id, [{ name: 'TaskTrack.log', data: Buffer.from(log) }], 'you');
    const a = store.cell(id)!.attachments![0];
    expect(a.errors!.summary).toMatch(/^3 errors/);
    runner.script['Lead:Understand'] = [{ status: 'question', extra: { question: 'x' } }];
    await settle();
    expect(runner.calls[0].prompt).toContain('AutoHive found the errors in this log');
    expect(runner.calls[0].prompt).toContain(a.errors!.file);
  });

  it('a UAT config is compared with the DEV config: changed values shown, secrets hidden', async () => {
    await setup({});
    const id = await hive.newCell('crew', 'Only in UAT', 'x', null);
    const uat =
      '<configuration><appSettings><add key="ReminderIntervalMinutes" value="99999"/><add key="PAL_BaseUrl" value="http://uat-pal/api"/><add key="SmtpPassword" value="uatsecret"/></appSettings><connectionStrings><add name="Main" connectionString="Server=UATSQL;Database=Crew;User Id=app;Password=p@ss"/></connectionStrings></configuration>';
    await hive.addAttachments(id, [{ name: 'web.UAT.config', data: Buffer.from(uat) }], 'you');
    const a = store.cell(id)!.attachments![0];
    expect(a.env).toBe('UAT');
    expect(a.config!.summary).toMatch(/settings differ from DEV/);
    const list = await hive.configCompare(id);
    const rows = list[0].rows;
    expect(rows.find((r) => r.key === 'appSettings › ReminderIntervalMinutes')).toMatchObject({ a: '99999', b: '30', kind: 'changed' });
    expect(rows.find((r) => r.key === 'appSettings › SmtpPassword')).toMatchObject({ a: '(hidden)', b: '(hidden)', secret: true });
    expect(rows.find((r) => r.key === 'connectionStrings › Main › Server')).toMatchObject({ a: 'UATSQL', b: 'DEVSQL' });
    expect(rows.find((r) => r.key === 'connectionStrings › Main › Password')!.a).toBe('(hidden)');
    const md = fs.readFileSync(path.join(store.dir, 'cells', id, 'attachments', 'config-diff.md'), 'utf8');
    expect(md).not.toContain('uatsecret');
    expect(md).not.toContain('p@ss');
    // A PROD one too: also compared with UAT.
    await hive.addAttachments(id, [{ name: 'web.Production.config', data: Buffer.from(uat.replace('99999', '30')) }], 'you');
    const both = await hive.configCompare(id);
    expect(both.map((c) => `${c.a}/${c.b}`)).toEqual(['UAT/DEV', 'PROD/DEV', 'PROD/UAT']);
    await hive.setAttachmentEnv(id, store.cell(id)!.attachments![1].file, 'Pre-prod');
    expect(store.cell(id)!.attachments![1].env).toBe('Pre-prod');
  });

  it('JSON configs flatten by path; names say the environment', () => {
    const a = flattenJson('{"Logging":{"LogLevel":{"Default":"Warning"}},"Jwt":{"Secret":"abc"},"ConnectionStrings":{"Db":"Server=A;Database=B;Password=c"}}');
    const b = flattenJson('{"Logging":{"LogLevel":{"Default":"Information"}},"Jwt":{"Secret":"xyz"},"ConnectionStrings":{"Db":"Server=A;Database=B;Password=d"}}');
    const rows = compareFlat(a, b, false);
    expect(rows.find((r) => r.key === 'Logging:LogLevel:Default')).toMatchObject({ a: 'Warning', b: 'Information' });
    expect(rows.find((r) => r.key === 'Jwt:Secret')).toMatchObject({ a: '(hidden)', secret: true });
    expect(rows.some((r) => r.key.includes('Server'))).toBe(false);
    expect(envFromName('appsettings.Production.json')).toBe('PROD');
    expect(envFromName('web.PreProd.config')).toBe('Pre-prod');
    expect(envFromName('web.UAT.config')).toBe('UAT');
    expect(flattenXml('<configuration xmlns:xdt="x"><appSettings><add key="A" value="1" xdt:Transform="SetAttributes"/></appSettings></configuration>').transform).toBe(true);
  });
});

describe('back up and share your setup (13)', () => {
  it('a backup has bees, rules by project name, templates and settings, never the PAT or paths; import can add alongside', async () => {
    await setup({});
    const cfg = store.getConfig();
    store.setConfig({
      ...cfg,
      azurePatEnc: 'SECRET-PAT',
      claudePath: 'C:\\tools\\claude.exe',
      rules: [{ id: 'r1', text: 'Use Dapper, not EF.', scope: 'projects', projectIds: ['crew'], beeIds: [], enabled: true }],
      builtInRules: { 'builtin-vcs': { deleted: true } },
      typing: { ...cfg.typing, words: ['MAOPX'] }
    });
    const b = hive.setupBackup();
    expect(b.text).not.toContain('SECRET-PAT');
    expect(b.text).not.toContain('claude.exe');
    expect(b.text).not.toContain(folder.replace(/\\/g, '\\\\'));
    const file = path.join(tmp('bk-'), b.name);
    fs.writeFileSync(file, b.text);
    const j = readSetup(file);
    expect(j.rules[0].projectNames).toEqual(['Crew']);

    // On another PC: no Crew project yet, an older Coder.
    const other = { ...DEFAULT_CONFIG, rules: [] };
    const prev = previewSetup(file, j, other, defaultBees(), []);
    expect(prev.rules[0].missingProjects).toEqual(['Crew']);
    expect(prev.builtIn).toEqual([expect.objectContaining({ id: 'builtin-vcs', change: 'deleted' })]);
    const r = applySetup(j, { bees: 'add', rules: 'replace', templates: 'skip', settings: 'replace' }, other, defaultBees(), []);
    expect(r.cfg.rules[0].pendingProjects).toEqual(['Crew']);
    expect(r.bees.filter((x) => x.name.endsWith('(imported)')).length).toBe(defaultBees().length);
    expect(r.cfg.typing.words).toContain('MAOPX');
    expect(r.cfg.azurePatEnc).toBe('');
    expect(r.cfg.paused).toBe(other.paused);
    expect(r.said).toMatch(/^Imported .*bees, 1 rule, settings\.$/);

    // The rule joins the project when a project with that name is added.
    store.setConfig({ ...store.getConfig(), rules: r.cfg.rules });
    await hive.saveProject({ ...store.projects()[0], id: 'crew2', name: 'Crew', repoPath: tmp('crew2-') });
    const linked = store.getConfig().rules[0];
    expect(linked.projectIds).toEqual(['crew2']);
    expect(linked.pendingProjects).toBeUndefined();
  });

  it('a backup is made before a new version changes the data', async () => {
    await setup({});
    const dir = store.dir;
    hive.saveConfig({ lastVersion: '0.8.0' });
    hive.shutdown();
    const again = new Hive({
      settings: (hive as unknown as { d: { settings: SettingsStore } }).d.settings,
      runner,
      fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
      secrets: { available: () => true, encrypt: (t) => t, decrypt: (t) => t },
      onChange: () => undefined,
      onMoveProgress: () => undefined,
      version: '0.9.0'
    });
    await again.init();
    again.queen.stopTimer();
    const backups = fs.readdirSync(path.join(dir, 'setup-backups'));
    expect(backups[0]).toMatch(/^before-0\.8\.0-to-0\.9\.0-/);
  });
});
