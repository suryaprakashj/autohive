import fs from 'node:fs';
import path from 'node:path';
import type { CleanupOptions, Cell, Project, StorageItem } from '../shared/types';
import type { Store } from './db';
import { folderSize } from './folder';
import { localDate } from './util';

const FINISHED = ['merged', 'handed', 'cancelled'];
const OPEN = ['queued', 'running', 'approval', 'question', 'escalated', 'honey'];

const sizeOf = (p: string) => {
  try {
    const st = fs.statSync(p);
    return st.isDirectory() ? folderSize(p) : st.size;
  } catch {
    return 0;
  }
};

const logsOf = (dataDir: string, cellId: string) => {
  const dir = path.join(dataDir, 'logs');
  try {
    return fs.readdirSync(dir).filter((f) => f.startsWith(cellId + '-')).map((f) => path.join(dir, f));
  } catch {
    return [];
  }
};

/** Work folders in the data folder that no open task points at. */
function leftoverWorktrees(dataDir: string, cells: Cell[]): { repoProject: string; dir: string }[] {
  const root = path.join(dataDir, 'worktrees');
  const inUse = new Set(cells.filter((c) => OPEN.includes(c.status) && c.worktree).map((c) => path.resolve(c.worktree)));
  const out: { repoProject: string; dir: string }[] = [];
  for (const p of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const pdir = path.join(root, p);
    if (!fs.statSync(pdir).isDirectory()) continue;
    for (const c of fs.readdirSync(pdir)) {
      const dir = path.join(pdir, c);
      if (!inUse.has(path.resolve(dir))) out.push({ repoProject: p, dir });
    }
  }
  return out;
}

/** What is taking space in the data folder, by kind. */
export function storageReport(store: Store, dataDir: string): StorageItem[] {
  const cells = store.cells();
  const finished = cells.filter((c) => FINISHED.includes(c.status));
  const finishedBytes = finished.reduce((s, c) => s + sizeOf(path.join(dataDir, 'cells', c.id)), 0);
  const logsDir = path.join(dataDir, 'logs');
  const logFiles = fs.existsSync(logsDir) ? fs.readdirSync(logsDir) : [];
  const finishedIds = new Set(finished.map((c) => c.id));
  const finishedLogs = logFiles.filter((f) => finishedIds.has(f.split('-')[0]));
  const backups = path.join(dataDir, 'backups');
  const backupFiles = fs.existsSync(backups) ? fs.readdirSync(backups) : [];
  const leftovers = leftoverWorktrees(dataDir, cells);
  const snapshots = path.join(dataDir, 'snapshots');
  return [
    { key: 'finished', label: 'Finished tasks', count: finished.length, bytes: finishedBytes, detail: 'Bee answers and plans of tasks that are done, taken over or removed' },
    { key: 'logs', label: 'Bee run logs', count: finishedLogs.length, bytes: finishedLogs.reduce((s, f) => s + sizeOf(path.join(logsDir, f)), 0), detail: `Logs of finished tasks (all logs: ${logFiles.length})` },
    { key: 'backups', label: 'Daily backups', count: backupFiles.length, bytes: sizeOf(backups), detail: 'One database copy per day' },
    { key: 'worktrees', label: 'Leftover work folders', count: leftovers.length, bytes: leftovers.reduce((s, l) => s + sizeOf(l.dir), 0), detail: 'Work folders no open task uses' },
    { key: 'snapshots', label: 'Folder snapshots', count: fs.existsSync(snapshots) ? fs.readdirSync(snapshots).length : 0, bytes: sizeOf(snapshots), detail: 'Used to compare and undo changes in direct mode' },
    { key: 'database', label: 'Database', count: 1, bytes: sizeOf(path.join(dataDir, 'autohive.db')), detail: 'Projects, bees, tasks and history' }
  ];
}

export interface CleanupHooks {
  removeWorktree(projectId: string, dir: string): Promise<void>;
}

/** Remove what the options ask for. Open tasks are never touched. Returns bytes freed and tasks removed. */
export async function cleanup(store: Store, dataDir: string, projects: Project[], o: CleanupOptions, hooks: CleanupHooks): Promise<{ freedBytes: number; removedTasks: number }> {
  const before = folderSize(dataDir);
  const cells = store.cells();
  let removedTasks = 0;

  if (o.finishedOlderThanDays !== null) {
    const cutoff = Date.now() - o.finishedOlderThanDays * 86_400_000;
    for (const c of cells.filter((x) => FINISHED.includes(x.status))) {
      const when = new Date(c.finishedAt ?? c.updatedAt).getTime();
      if (when > cutoff) continue;
      fs.rmSync(path.join(dataDir, 'cells', c.id), { recursive: true, force: true });
      for (const f of logsOf(dataDir, c.id)) fs.rmSync(f, { force: true });
      if (o.removeFromHistory) {
        store.deleteCell(c.id);
        removedTasks++;
      }
    }
  }

  if (o.logs) {
    for (const c of cells.filter((x) => FINISHED.includes(x.status))) for (const f of logsOf(dataDir, c.id)) fs.rmSync(f, { force: true });
  }

  if (o.keepBackups !== null) {
    const dir = path.join(dataDir, 'backups');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort() : [];
    const today = `autohive-${localDate()}.db`;
    for (const f of files.slice(0, Math.max(0, files.length - Math.max(1, o.keepBackups)))) if (f !== today) fs.rmSync(path.join(dir, f), { force: true });
  }

  if (o.leftoverWorktrees) {
    for (const l of leftoverWorktrees(dataDir, store.cells())) {
      await hooks.removeWorktree(l.repoProject, l.dir).catch(() => undefined);
      fs.rmSync(l.dir, { recursive: true, force: true });
    }
  }

  if (o.snapshots) {
    // A snapshot is only needed while a task in that folder is open; it is made again next time.
    const open = store.cells().filter((c) => OPEN.includes(c.status));
    for (const p of projects) {
      if (open.some((c) => c.projectId === p.id)) continue;
      fs.rmSync(path.join(dataDir, 'snapshots', p.id), { recursive: true, force: true });
    }
    for (const c of store.cells()) {
      if (c.workMode === 'direct' && c.baseRef && !OPEN.includes(c.status)) {
        c.baseRef = undefined;
        store.saveCell(c);
      }
    }
  }

  if (o.compact) store.compact();
  else store.saveNow();
  return { freedBytes: Math.max(0, before - folderSize(dataDir)), removedTasks };
}
