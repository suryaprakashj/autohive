import fs from 'node:fs';
import path from 'node:path';
import { explainGitError, gitEnv } from './gitenv';
import { run } from './util';

export class GitError extends Error {}

/** Thin wrapper over the git command line, the same git the developer already uses. */
export class Git {
  async git(cwd: string, args: string[], timeoutMs = 120_000): Promise<string> {
    const r = await run('git', args, { cwd, timeoutMs, env: gitEnv() });
    if (r.code !== 0) throw new GitError(explainGitError(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim().slice(0, 600)}`));
    return r.stdout.trim();
  }

  async isRepo(dir: string): Promise<boolean> {
    try {
      return (await this.git(dir, ['rev-parse', '--is-inside-work-tree'])) === 'true';
    } catch {
      return false;
    }
  }

  async currentBranch(repo: string): Promise<string> {
    return this.git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '');
  }

  async branches(repo: string): Promise<{ current: string; local: string[]; remote: string[] }> {
    const current = await this.currentBranch(repo);
    const local = (await this.git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).catch(() => '')).split(/\r?\n/).filter(Boolean);
    const remote = (await this.git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']).catch(() => ''))
      .split(/\r?\n/)
      .filter((b) => b && b !== 'origin/HEAD' && b !== 'origin')
      .map((b) => b.replace(/^origin\//, ''));
    return { current, local: local.sort(), remote: [...new Set(remote)].sort() };
  }

  async defaultBranch(repo: string): Promise<string> {
    try {
      const ref = await this.git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
      return ref.replace(/^origin\//, '');
    } catch {
      for (const b of ['main', 'master', 'develop']) {
        try {
          await this.git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]);
          return b;
        } catch {
          /* try the next */
        }
      }
      return 'main';
    }
  }

  /** A separate working folder for one cell, on its own branch, so the developer's checkout is never touched. */
  async createWorktree(repo: string, worktree: string, branch: string, base: string): Promise<void> {
    if (fs.existsSync(path.join(worktree, '.git'))) return;
    fs.mkdirSync(path.dirname(worktree), { recursive: true });
    let start = base;
    try {
      await this.git(repo, ['fetch', 'origin', base], 300_000);
      start = `origin/${base}`;
    } catch {
      /* offline or no remote: start from the local branch */
    }
    await this.git(repo, ['worktree', 'add', '-B', branch, worktree, start], 300_000);
  }

  async removeWorktree(repo: string, worktree: string): Promise<void> {
    if (!worktree || !fs.existsSync(worktree)) return;
    try {
      await this.git(repo, ['worktree', 'remove', '--force', worktree]);
    } catch {
      fs.rmSync(worktree, { recursive: true, force: true });
      await this.git(repo, ['worktree', 'prune']).catch(() => undefined);
    }
  }

  async moveWorktree(repo: string, from: string, to: string): Promise<void> {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    await this.git(repo, ['worktree', 'move', from, to]);
  }

  /** Commit whatever the bee changed. Returns false when there was nothing to commit. */
  async commitAll(worktree: string, message: string): Promise<boolean> {
    const status = await this.git(worktree, ['status', '--porcelain']);
    if (!status) return false;
    await this.git(worktree, ['add', '-A']);
    // Commits carry the developer's own git name; AutoHive only fills in when none is set.
    const email = await this.git(worktree, ['config', 'user.email']).catch(() => '');
    const identity = email ? [] : ['-c', 'user.name=AutoHive', '-c', 'user.email=autohive@localhost'];
    await this.git(worktree, [...identity, 'commit', '-m', message]);
    return true;
  }

  /** Files changed on the branch compared with the base branch (remote copy first, then local). */
  async changedFiles(worktree: string, base: string): Promise<string[]> {
    for (const ref of [`origin/${base}`, base]) {
      try {
        const out = await this.git(worktree, ['diff', '--name-only', `${ref}...HEAD`]);
        return out ? out.split(/\r?\n/) : [];
      } catch {
        /* try the local branch */
      }
    }
    return [];
  }

  async deleteBranch(repo: string, branch: string): Promise<void> {
    await this.git(repo, ['branch', '-D', branch]);
  }

  async push(worktree: string, branch: string): Promise<void> {
    await this.git(worktree, ['push', '-u', 'origin', branch], 300_000);
  }
}
