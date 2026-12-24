import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkoutHookScript, checkoutHookSettings, codeWords, tfAdd, tfShelve } from '../src/main/tfvc';

/** A pretend tf.exe that records its arguments. */
function fakeTf() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-'));
  const log = path.join(dir, 'calls.txt');
  const tf = path.join(dir, 'tf');
  fs.writeFileSync(tf, `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n'); console.log('ok');\n`);
  fs.chmodSync(tf, 0o755);
  return { tf, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}

describe('TFVC helpers', () => {
  it('builds a Claude Code hook that checks out read-only files before an edit', () => {
    const s = JSON.parse(checkoutHookSettings("C:\\Program Files\\VS\\TF.exe"));
    const hook = s.hooks.PreToolUse[0];
    expect(hook.matcher).toContain('Edit');
    const encoded = /-EncodedCommand (\S+)$/.exec(hook.hooks[0].command)![1];
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(checkoutHookScript("C:\\Program Files\\VS\\TF.exe"));
    expect(checkoutHookScript("C:\\a'b\\TF.exe")).toContain("& 'C:\\a''b\\TF.exe' checkout");
  });

  it('adds new files and shelves without checking in', async () => {
    const { tf, calls } = fakeTf();
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    fs.mkdirSync(path.join(folder, 'Services'));
    fs.writeFileSync(path.join(folder, 'Services', 'New.cs'), 'x');
    expect((await tfAdd(tf, folder, ['Services/New.cs', 'Gone.cs'])).ok).toBe(true);
    const r = await tfShelve(tf, folder, 'AutoHive #225799 fix', 'Bee changes', ['Services/New.cs', 'Services/Old.cs']);
    expect(r.ok).toBe(true);
    expect(r.message).toContain('nothing was checked in');
    expect(calls()).toEqual([
      ['add', 'Services\\New.cs', '/noprompt'],
      ['shelve', 'AutoHive #225799 fix', '/comment:Bee changes', '/replace', '/noprompt', 'Services\\New.cs', 'Services\\Old.cs']
    ]);
    expect(calls().some((c) => c.includes('checkin'))).toBe(false);
  });

  it('picks code names out of a task, for finding related tasks', () => {
    expect(codeWords('Timeout in Task.USP_Notification_User from GetNotificationUser in ProfileService.cs, nothing else')).toEqual(['task.usp_notification_user', 'getnotificationuser', 'profileservice.cs']);
  });
});
