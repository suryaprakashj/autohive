import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { syncProject } from '../src/main/sync';
import { normalizeProject } from '../src/shared/types';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString().trim();

describe('sync', () => {
  it('pulls the working branch only when it is safe', async () => {
    const root = tmp('sync-');
    git(root, ['init', '-q', '--bare', 'origin.git']);
    git(root, ['clone', '-q', 'origin.git', 'mine']);
    git(root, ['clone', '-q', 'origin.git', 'teammate']);
    const mine = path.join(root, 'mine');
    const mate = path.join(root, 'teammate');
    git(mine, ['checkout', '-q', '-b', 'Surya']);
    fs.writeFileSync(path.join(mine, 'a.cs'), 'v1');
    git(mine, ['add', '.']);
    git(mine, ['commit', '-qm', 'one']);
    git(mine, ['push', '-q', '-u', 'origin', 'Surya']);
    git(mate, ['fetch', '-q']);
    git(mate, ['checkout', '-q', 'Surya']);
    fs.writeFileSync(path.join(mate, 'a.cs'), 'v2');
    git(mate, ['commit', '-qam', 'two']);
    git(mate, ['push', '-q']);

    const p = normalizeProject({ id: 'x', name: 'X', repoPath: mine, vcs: 'git', workMode: 'direct', workBranch: 'Surya' });
    fs.writeFileSync(path.join(mine, 'a.cs'), 'my edit');
    expect((await syncProject(p)).message).toMatch(/uncommitted/);
    git(mine, ['checkout', '--', 'a.cs']);
    expect(await syncProject(p)).toMatchObject({ ok: true, message: 'Updated Surya from the server.' });
    expect(fs.readFileSync(path.join(mine, 'a.cs'), 'utf8')).toBe('v2');
    expect((await syncProject(p)).message).toBe('Already up to date.');
    expect((await syncProject({ ...p, workBranch: 'main' })).message).toMatch(/not main/);
  });

  it('runs Get Latest through tf.exe for TFVC, and explains when it is missing', async () => {
    const ws = tmp('tfvc-');
    const p = normalizeProject({ id: 't', name: 'VOYAGE', repoPath: ws, vcs: 'tfvc', workMode: 'direct' });
    expect((await syncProject(p, null)).message).toMatch(/Get Latest in Visual Studio/);
    const fakeTf = path.join(tmp('tf-'), 'tf');
    fs.writeFileSync(fakeTf, '#!/bin/sh\necho "$PWD"\necho "Replacing Services/ProfileService.cs"\necho "Getting Services/New.cs"\n');
    fs.chmodSync(fakeTf, 0o755);
    expect(await syncProject(p, fakeTf)).toEqual({ ok: true, message: 'Got latest from TFS (2 files).' });
  });
});
