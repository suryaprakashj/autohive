import { Portal } from './components';
import { useEffect, useState } from 'react';
import type { MergePolicy, SyncInfo } from '../shared/types';
import { hive, useHive } from './api';
import { ChangesModal } from './Changes';

/**
 * Get latest for a project. With no task open in the folder it just runs. With one open, it asks
 * how to handle lines both the team and the bees changed, then sets the bees' changes aside,
 * gets the latest, and puts them back on top.
 */
export function useGetLatest(projectId: string) {
  const { toast } = useHive();
  const [info, setInfo] = useState<SyncInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const i = await hive().syncInfo(projectId);
      if (i.busy) return toast(`A bee is working in this folder right now (${i.busy}). Sync when it stops.`, true);
      if (i.openTask) return setInfo(i);
      const r = await hive().syncProject(projectId);
      toast(r.message, !r.ok);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const modal = info?.openTask ? <GetLatestModal projectId={projectId} task={info.openTask} onClose={() => setInfo(null)} /> : null;
  return { start, busy, modal };
}

export function GetLatestButton({ projectId, label = 'Sync', className = 'btn small' }: { projectId: string; label?: string; className?: string }) {
  const g = useGetLatest(projectId);
  return (
    <>
      <button className={className} disabled={g.busy} onClick={g.start}>
        {g.busy ? 'Syncing…' : label}
      </button>
      {g.modal}
    </>
  );
}

function GetLatestModal({ projectId, task, onClose }: { projectId: string; task: NonNullable<SyncInfo['openTask']>; onClose: () => void }) {
  const { state, toast } = useHive();
  const [policy, setPolicy] = useState<MergePolicy>('ask');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; conflicts?: number } | null>(null);
  const [resolve, setResolve] = useState(false);
  const project = state.projects.find((p) => p.id === projectId);
  const cell = state.cells.find((c) => c.id === task.id);
  const server = project?.vcs === 'tfvc' ? 'TFS (Get Latest)' : project?.vcs === 'git' ? 'the server (git pull)' : 'the server';
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !running && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [running]);

  const go = async () => {
    setRunning(true);
    try {
      const r = await hive().syncProject(projectId, policy);
      setResult(r);
      if (!r.conflicts) toast(r.ok ? 'Synced. The bees’ changes are back on top.' : r.message, !r.ok);
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message });
    } finally {
      setRunning(false);
    }
  };

  if (resolve && cell) return <ChangesModal cell={cell} onClose={onClose} startWithConflicts />;
  return (
    <Portal>
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !running && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Sync">
        <div className="col" style={{ gap: 4 }}>
          <h2>Sync</h2>
          <p className="small muted clamp2">
            Open task in this folder: <b>{task.title}</b>
          </p>
        </div>
        {task.conflicts > 0 ? (
          <>
            <p>
              This task still has {task.conflicts} conflict{task.conflicts === 1 ? '' : 's'} from the last sync. Resolve {task.conflicts === 1 ? 'it' : 'them'} first, then sync again.
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={onClose}>Close</button>
              {cell && <button className="btn primary" onClick={() => setResolve(true)}>Resolve conflicts</button>}
            </div>
          </>
        ) : result ? (
          <>
            <p className={result.ok ? '' : 'bad'} style={{ fontWeight: result.ok ? 400 : 700 }}>{result.message}</p>
            {!!result.conflicts && (
              <div className="notice">
                <b>{result.conflicts} file{result.conflicts === 1 ? ' needs' : 's need'} your choice.</b> Until you choose, {result.conflicts === 1 ? 'it keeps' : 'they keep'} your team’s version in the folder.
                The bees’ version is kept safe, and the task waits.
              </div>
            )}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={onClose}>{result.conflicts ? 'Later' : 'Close'}</button>
              {!!result.conflicts && cell && <button className="btn primary" onClick={() => setResolve(true)}>Resolve conflicts now</button>}
            </div>
          </>
        ) : (
          <>
            <p className="muted">Your team may have checked in changes since the bees started. AutoHive brings them in without mixing them into the bees’ changes:</p>
            <ol className="steps-plain">
              <li>Sets the bees’ changes aside. They are kept safe in a snapshot.</li>
              <li>Gets the latest code from {server}, the same as Visual Studio does.</li>
              <li>Puts the bees’ changes back on top. Files that only one side changed come back as they are. Files both changed are combined line by line, like a Git merge.</li>
            </ol>
            <fieldset className="radios">
              <legend>If your team and the bees changed the same lines</legend>
              {(
                [
                  ['ask', 'Let me choose (recommended)', 'For each conflict, pick the team’s version, the bees’ version or both, then merge.'],
                  ['team', 'Keep my team’s version', 'The bees’ edits on those lines are dropped. Everything else from the bees comes back.'],
                  ['bees', 'Keep the bees’ version', 'Your team’s edits on those lines are replaced in your folder. Check carefully before you check in.']
                ] as [MergePolicy, string, string][]
              ).map(([v, l, d]) => (
                <label key={v} className="check" style={{ alignItems: 'flex-start' }}>
                  <input type="radio" name="policy" checked={policy === v} onChange={() => setPolicy(v)} />
                  <span>
                    {l}
                    <span className="small muted" style={{ display: 'block' }}>{d}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" disabled={running} onClick={onClose}>Cancel</button>
              <button className="btn primary" disabled={running} onClick={go}>{running ? 'Syncing…' : 'Sync and merge'}</button>
            </div>
          </>
        )}
      </div>
    </div>
    </Portal>
  );
}
