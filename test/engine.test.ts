import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseOptions, parseResult } from '../src/main/bees';
import { Azure, orgUrl, serverUrl } from '../src/main/azure';
import { resolveClaude } from '../src/main/claudepath';
import { Store } from '../src/main/db';
import { detectProfile } from '../src/main/detect';
import { checkFolder, moveDataFolder, riskyLocation } from '../src/main/folder';
import { Git } from '../src/main/git';
import { SettingsStore } from '../src/main/settings';
import type { MoveProgress } from '../src/shared/types';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (f: string, s = '') => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};

describe('project detection', () => {
  it('finds .NET + Angular commands', () => {
    const r = tmp('det-');
    write(path.join(r, 'Claims.sln'));
    write(path.join(r, 'src/Claims.Api/Claims.Api.csproj'));
    write(path.join(r, 'src/ClientApp/angular.json'), '{}');
    write(path.join(r, 'src/ClientApp/package.json'), JSON.stringify({ scripts: { build: 'ng build', test: 'ng test', lint: 'ng lint' } }));
    write(path.join(r, 'node_modules/x/package.json'), JSON.stringify({ scripts: { test: 'x' } }));
    const p = detectProfile(r);
    expect(p.kinds).toEqual(['.NET', 'Angular']);
    expect(p.build).toEqual(['dotnet build Claims.sln', 'npm --prefix src/ClientApp run build']);
    expect(p.test).toEqual(['dotnet test Claims.sln', 'npm --prefix src/ClientApp test -- --watch=false --browsers=ChromeHeadless']);
    expect(p.lint).toEqual(['npm --prefix src/ClientApp run lint']);
    expect(p.needs).toEqual(['dotnet', 'npm']);
  });

  it('finds Java with Maven and Gradle', () => {
    const m = tmp('mvn-');
    write(path.join(m, 'pom.xml'));
    write(path.join(m, 'module/pom.xml'));
    expect(detectProfile(m).test).toEqual(['mvn -q -B test']);
    const g = tmp('gradle-');
    write(path.join(g, 'build.gradle'));
    write(path.join(g, 'gradlew'));
    const p = detectProfile(g);
    expect(p.test).toEqual(['./gradlew test']);
    expect(p.needs).toEqual(['java']);
  });
});

describe('bee results', () => {
  it('reads the status line', () => {
    const r = parseResult('Plan...\nAUTOHIVE_RESULT {"status": "question", "summary": "Need info", "question": "Which API?"}', false, ['question']);
    expect(r).toMatchObject({ outcome: 'question', question: 'Which API?', body: 'Plan...' });
  });
  it('treats a status the bee may not use as failed, and a missing line as done', () => {
    expect(parseResult('x\nAUTOHIVE_RESULT {"status": "changes"}', false, []).outcome).toBe('failed');
    expect(parseResult('All good.', false, []).outcome).toBe('done');
    expect(parseResult('Auth error', true, []).outcome).toBe('failed');
  });
  it('reads the planner option cards', () => {
    const o = parseOptions('# Plan\n```autohive-options\n[{"name":"Option B","pros":["Fast"],"cons":[],"risk":"Low","effort":"M","score":4.4,"recommended":true}]\n```');
    expect(o[0]).toMatchObject({ name: 'Option B', pros: ['Fast'], score: 4.4, recommended: true });
  });
});

describe('Azure DevOps address', () => {
  it('accepts cloud names and both URL styles', () => {
    expect(orgUrl('contoso')).toBe('https://dev.azure.com/contoso');
    expect(orgUrl('https://dev.azure.com/contoso/Claims')).toBe('https://dev.azure.com/contoso');
    expect(orgUrl('https://contoso@dev.azure.com/contoso/Claims/_git/repo')).toBe('https://dev.azure.com/contoso');
    expect(orgUrl('https://contoso.visualstudio.com/')).toBe('https://dev.azure.com/contoso');
  });
  it('keeps the collection of an Azure DevOps Server (TFS) address', () => {
    expect(orgUrl('tfs.contoso.com/tfs/Contoso.Shipping'.replace(/^/, 'https://'))).toBe('https://tfs.contoso.com/tfs/Contoso.Shipping');
    expect(orgUrl('https://tfs.contoso.com/tfs/Contoso.Shipping/Contoso.Shipping.Framework.Libraries/_git/x')).toBe('https://tfs.contoso.com/tfs/Contoso.Shipping');
    expect(orgUrl('http://devops.local:8080/DefaultCollection/Proj')).toBe('http://devops.local:8080/DefaultCollection');
  });
  it('connects once to the server, whatever link is pasted', () => {
    expect(serverUrl('https://tfs.contoso.com/tfs/Contoso.Shipping')).toBe('https://tfs.contoso.com/tfs');
    expect(serverUrl('https://tfs.contoso.com/tfs/Contoso.Fleet5/Some.Project/_boards')).toBe('https://tfs.contoso.com/tfs');
    expect(serverUrl('https://tfs.contoso.com/tfs')).toBe('https://tfs.contoso.com/tfs');
    expect(serverUrl('https://dev.azure.com/contoso/Claims')).toBe('https://dev.azure.com/contoso');
  });
  it('lists the collections on a server', async () => {
    const urls: string[] = [];
    const az = new Azure('https://tfs.contoso.com/tfs', async () => '', async (url) => {
      urls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify({ value: [{ name: 'Contoso.Fleet5' }, { name: 'Contoso.Shipping' }] }) };
    });
    expect(await az.collections()).toEqual(['Contoso.Fleet5', 'Contoso.Shipping']);
    expect(urls[0]).toMatch(/^https:\/\/tfs\.contoso\.com\/tfs\/_apis\/projectCollections\?\$top=200&api-version=7\.1$/);
  });
  it('falls back to an older API version on an older server, and comments through history', async () => {
    const calls: { url: string; method?: string; body?: string; headers?: Record<string, string> }[] = [];
    const fetchFn = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      calls.push({ url, ...init });
      const v = /api-version=([\d.]+)/.exec(url)![1];
      if (Number(v) > 6) return { ok: false, status: 400, text: async () => JSON.stringify({ message: `The requested REST API version of ${v} is out of range for this server.` }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ value: [{ name: 'Framework.Libraries' }] }) };
    };
    const az = new Azure('https://tfs.contoso.com/tfs/Contoso.Shipping', async () => '', fetchFn);
    expect(await az.projects()).toEqual(['Framework.Libraries']);
    expect(calls.map((c) => /api-version=([\d.]+)/.exec(c.url)![1])).toEqual(['7.1', '7.0', '6.0']);
    expect(calls[0].headers?.Authorization).toBeUndefined(); // Windows login: no header
    await az.comment('p', 42, 'PR <ready>');
    const last = calls.at(-1)!;
    expect(last.url).toBe('https://tfs.contoso.com/tfs/Contoso.Shipping/_apis/wit/workitems/42?api-version=6.0');
    expect(last.method).toBe('PATCH');
    expect(JSON.parse(last.body!)[0]).toEqual({ op: 'add', path: '/fields/System.History', value: 'PR &lt;ready&gt;' });
  });
});

describe('finding Claude Code', () => {
  it('uses the newest copy from the Claude desktop app', () => {
    const app = tmp('appdata-');
    const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
    write(path.join(app, 'Claude/claude-code/2.1.345/a93061786b48', exe));
    write(path.join(app, 'Claude/claude-code/2.1.347/e269f208bade', exe));
    write(path.join(app, 'Claude/claude-code/2.1.99/x', exe));
    const newest = path.join(app, 'Claude/claude-code/2.1.347/e269f208bade', exe);
    expect(resolveClaude('', app)).toBe(newest);
    // an old pasted path follows the app's updates
    expect(resolveClaude(path.join(app, 'Claude/claude-code/2.1.345/a93061786b48', exe), app)).toBe(newest);
    expect(resolveClaude('claude', app)).toBe('claude');
    expect(resolveClaude('', tmp('empty-'))).toBe('claude');
  });
});

describe('settings pointer', () => {
  it('lives in one place at a time, portable first', () => {
    const prof = tmp('prof-');
    const exe = tmp('exe-');
    const s = new SettingsStore(prof, exe);
    expect(s.load()).toEqual({ dataDir: null, rememberIn: 'profile' });
    s.save({ dataDir: 'D:\\Hive', rememberIn: 'portable' });
    expect(s.load()).toEqual({ dataDir: 'D:\\Hive', rememberIn: 'portable' });
    s.save({ dataDir: 'D:\\Hive', rememberIn: 'profile' });
    expect(fs.existsSync(s.portableFile)).toBe(false);
    expect(s.load().rememberIn).toBe('profile');
  });
});

describe('data folder', () => {
  it('warns about network and OneDrive folders', () => {
    expect(riskyLocation('\\\\server\\share\\hive')).toMatch(/network/);
    expect(riskyLocation('C:\\Users\\me\\OneDrive - Contoso\\hive')).toMatch(/OneDrive/);
    expect(riskyLocation('D:\\AutoHive-Data')).toBeNull();
  });

  it('refuses a folder that is not empty', async () => {
    const d = tmp('full-');
    write(path.join(d, 'x.txt'), 'x');
    expect((await checkFolder(d)).problems.join()).toMatch(/not empty/);
  });

  it('moves the data and a live git worktree, verifies, and switches', async () => {
    const repo = tmp('repo-');
    const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
    git(['init', '-q', '-b', 'main']);
    write(path.join(repo, 'a.txt'), 'hello');
    git(['add', '.']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);

    const from = tmp('from-');
    const store = await Store.open(from);
    store.addEvent(null, 'hello');
    const wt = path.join(from, 'worktrees', 'p1', 'c1');
    await new Git().createWorktree(repo, wt, 'autohive/1-x', 'main');
    write(path.join(wt, 'b.txt'), 'bee work');
    store.saveNow();

    const to = path.join(tmp('to-'), 'Hive');
    const steps: MoveProgress['step'][] = [];
    let open: Store | null = store;
    await moveDataFolder(from, to, false, [{ repo, path: wt }], {
      pause: async () => undefined,
      closeDb: () => open?.close(),
      moveWorktree: (r, a, b) => new Git().moveWorktree(r, a, b),
      switchTo: async (d) => {
        open = await Store.open(d);
      },
      reopenOld: async () => undefined,
      resume: async () => undefined,
      progress: (p) => steps.push(p.step)
    });
    expect(steps).toContain('verify');
    expect(steps.at(-1)).toBe('done');
    expect(open!.events()[0].text).toBe('hello');
    expect(fs.readFileSync(path.join(to, 'worktrees/p1/c1/b.txt'), 'utf8')).toBe('bee work');
    expect(git(['worktree', 'list'])).toContain(path.join(to, 'worktrees', 'p1', 'c1'));
    expect(fs.existsSync(path.join(from, 'autohive.db'))).toBe(false);
  });

  it('leaves everything in place when the move fails', async () => {
    const from = tmp('from2-');
    const store = await Store.open(from);
    store.addEvent(null, 'keep');
    const to = path.join(tmp('to2-'), 'Hive');
    let reopened = false;
    await expect(
      moveDataFolder(from, to, false, [], {
        pause: async () => undefined,
        closeDb: () => store.close(),
        moveWorktree: async () => undefined,
        switchTo: async () => {
          throw new Error('disk full');
        },
        reopenOld: async () => {
          reopened = true;
        },
        resume: async () => undefined,
        progress: () => undefined
      })
    ).rejects.toThrow(/still using the old folder/);
    expect(reopened).toBe(true);
    expect(fs.existsSync(path.join(from, 'autohive.db'))).toBe(true);
    expect(fs.existsSync(path.join(to, 'autohive.db'))).toBe(false);
  });
});
