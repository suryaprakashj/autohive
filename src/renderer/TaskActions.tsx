import { useEffect, useState } from 'react';
import type { Cell } from '../shared/types';
import { hive, isRemoved, laterLabel, useHive } from './api';
import { Modal } from './components';
import { ChangesModal } from './Changes';
import { ShelveButton } from './Extras';

const FINISHED = ['merged', 'handed', 'cancelled'];
const WORK_START = 9;

const at = (d: Date, h: number, m = 0) => {
  const x = new Date(d);
  x.setHours(h, m, 0, 0);
  return x;
};
const isWorkday = (d: Date) => d.getDay() >= 1 && d.getDay() <= 5;
const timeText = (d: Date) => d.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The Later choices, worked out from now: later today, tomorrow morning, next working day. */
export function laterPresets(now = new Date()): { key: string; label: string; until: Date | null }[] {
  const out: { key: string; label: string; until: Date | null }[] = [];
  // Later today: in about 3 hours, on the quarter hour, if that is still today.
  const later = new Date(now.getTime() + 3 * 3600_000);
  later.setMinutes(Math.ceil(later.getMinutes() / 15) * 15, 0, 0);
  if (later.toDateString() === now.toDateString()) out.push({ key: 'today', label: `Later today (${later.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`, until: later });
  const tomorrow = at(new Date(now.getTime() + 86_400_000), WORK_START);
  out.push({ key: 'tomorrow', label: `Tomorrow morning (${timeText(tomorrow)})`, until: tomorrow });
  let next = new Date(now.getTime() + 86_400_000);
  while (!isWorkday(next)) next = new Date(next.getTime() + 86_400_000);
  const nextWork = at(next, WORK_START);
  if (nextWork.getTime() !== tomorrow.getTime()) out.push({ key: 'workday', label: `Next working day (${timeText(nextWork)})`, until: nextWork });
  return out;
}

/** A local "YYYY-MM-DDTHH:mm" for a datetime-local box. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Have the bees changed files in your folder for this task (direct mode)? */
function useFolderChanges(cell: Cell, when: boolean): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!when || cell.workMode !== 'direct' || !cell.baseRef || ['merged', 'handed'].includes(cell.status)) return setN(0);
    void hive()
      .cellChanges(cell.id)
      .then((s) => setN(s.files.length))
      .catch(() => setN(0));
  }, [when, cell.id]);
  return n;
}

/** Postpone: when it comes back, a note, and what happens to a working bee. */
export function LaterDialog({ cell, onClose }: { cell: Cell; onClose: () => void }) {
  const { act } = useHive();
  const presets = laterPresets();
  const [pick, setPick] = useState<string>(cell.later?.until ? 'pick' : cell.later ? 'back' : presets[0].key);
  const [custom, setCustom] = useState(localInput(cell.later?.until ? new Date(cell.later.until) : presets.find((p) => p.key === 'tomorrow')!.until!));
  const [note, setNote] = useState(cell.later?.note ?? '');
  const running = cell.status === 'running';
  const [finish, setFinish] = useState(false);
  const changes = useFolderChanges(cell, true);
  const [showChanges, setShowChanges] = useState(false);
  const until = pick === 'back' ? null : pick === 'pick' ? new Date(custom) : presets.find((p) => p.key === pick)?.until ?? null;
  const bad = pick === 'pick' && (!custom || Number.isNaN(until!.getTime()) || until!.getTime() <= Date.now());
  const save = async () => {
    const ok = await act(
      () => hive().postpone(cell.id, until ? until.toISOString() : null, note, running && finish),
      running && finish ? 'The bee finishes this step, then the task waits for later.' : `Postponed ${until ? `until ${timeText(until)}` : 'until you bring it back'}.`
    );
    if (ok) onClose();
  };
  return (
    <Modal title={cell.later ? 'Change when it comes back' : 'Do it later'} onClose={onClose}>
      <p className="small muted">It comes back exactly where it is now, with a notification. While it waits it does not count toward your limits, and no bee works on it.</p>
      <div className="col later-opts" role="radiogroup" aria-label="When it comes back">
        {[...presets.map((p) => ({ key: p.key, label: p.label })), { key: 'pick', label: 'Pick a date and time' }, { key: 'back', label: 'Until I bring it back' }].map((o) => (
          <label key={o.key} className={`access-opt${pick === o.key ? ' on' : ''}`}>
            <input type="radio" name="later" checked={pick === o.key} onChange={() => setPick(o.key)} />
            <span className="grow">{o.label}</span>
          </label>
        ))}
        {pick === 'pick' && (
          <input
            className="input"
            type="datetime-local"
            value={custom}
            min={localInput(new Date())}
            onChange={(e) => setCustom(e.target.value)}
            aria-label="Date and time it comes back"
          />
        )}
        {bad && <span className="small bad">Choose a time in the future.</span>}
      </div>
      <textarea className="input" rows={2} placeholder="A note for yourself (optional), e.g. waiting for the DB team" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      {running && (
        <div className="col" role="radiogroup" aria-label="The bee working on it" style={{ gap: 6 }}>
          <span className="small">
            <b>A bee is working on it now.</b>
          </span>
          <label className="check small">
            <input type="radio" name="finish" checked={!finish} onChange={() => setFinish(false)} />
            Stop now (it keeps its conversation; no try is used)
          </label>
          <label className="check small">
            <input type="radio" name="finish" checked={finish} onChange={() => setFinish(true)} />
            Let it finish this step first
          </label>
        </div>
      )}
      {!!changes && (
        <div className="notice small">
          <b>The bees’ changes to {changes} file{changes === 1 ? '' : 's'} stay in your project folder while it waits.</b> If you want them out of your way, shelve them first. AutoHive never shelves by itself.
          <div className="row" style={{ marginTop: 8, gap: 6 }}>
            <button className="btn small" onClick={() => setShowChanges(true)}>
              View changes
            </button>
            <ShelveButton cell={cell} />
          </div>
        </div>
      )}
      {showChanges && <ChangesModal cell={cell} onClose={() => setShowChanges(false)} />}
      <div className="row">
        <button className="btn primary" disabled={bad} onClick={save}>
          {cell.later ? 'Change time' : 'Postpone'}
        </button>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** Delete for good: what goes, what never does, and a warning when the bees' changes are still in the folder. */
export function DeleteDialog({ cells, onClose }: { cells: Cell[]; onClose: () => void }) {
  const { act, toast } = useHive();
  const one = cells.length === 1 ? cells[0] : null;
  const changes = useFolderChanges(one ?? cells[0], !!one);
  const manyWithChanges = cells.filter((c) => c.workMode === 'direct' && c.baseRef && !['merged', 'handed'].includes(c.status)).length;
  const branches = cells.filter((c) => c.workMode !== 'direct' && c.branch?.startsWith('autohive/'));
  const [alsoBranch, setAlsoBranch] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const working = cells.some((c) => c.status === 'running');
  const go = async () => {
    const ids = cells.map((c) => c.id);
    const ok = await act(async () => {
      for (const id of ids) await hive().deleteCell(id, alsoBranch);
    });
    if (!ok) return;
    onClose();
    toast(one ? `Deleted “${one.title}”.` : `Deleted ${ids.length} tasks.`, false, {
      label: 'Undo',
      run: () =>
        void act(async () => {
          for (const id of ids) await hive().undoDelete(id);
        }, one ? 'Brought back.' : 'Brought them back.')
    });
  };
  return (
    <Modal title={one ? 'Delete this task for good?' : `Delete ${cells.length} tasks for good?`} onClose={onClose}>
      <p>
        {one ? <b>{one.title}</b> : `${cells.length} tasks`}: the record, the conversation, the bees’ answers, attachments, sketches and logs are deleted.
        {working ? ' The bee working on it is stopped first.' : ''}
      </p>
      <p className="small muted">Never your project folder, and nothing on TFS or the server.{one?.prUrl ? ' The pull request stays as it is.' : ''} You can undo for 10 seconds.</p>
      {(!!changes || (!one && manyWithChanges > 0)) && (
        <div className="notice small">
          <b>{one ? `The bees’ changes to ${changes} file${changes === 1 ? '' : 's'} are still in your project folder.` : `${manyWithChanges} of these tasks may have changes in your project folder.`}</b> Deleting the task does not undo them: they stay as they are.
          {one && (
            <div style={{ marginTop: 8 }}>
              <button className="btn small" onClick={() => setShowChanges(true)}>
                View changes
              </button>
            </div>
          )}
        </div>
      )}
      {branches.length > 0 && (
        <label className="check small">
          <input type="checkbox" checked={alsoBranch} onChange={(e) => setAlsoBranch(e.target.checked)} />
          Also delete {branches.length === 1 ? <>its branch <code>{branches[0].branch}</code></> : `their ${branches.length} AutoHive branches`} on this PC (never on the server)
        </label>
      )}
      {showChanges && one && <ChangesModal cell={one} onClose={() => setShowChanges(false)} />}
      <div className="row">
        <button className="btn danger" onClick={go}>
          Delete for good
        </button>
        <button className="btn" onClick={onClose} autoFocus>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/**
 * Remove, Delete, Later, Restore and Bring back for one task, with their dialogs. Every stage has
 * them. Returns the actions and the dialogs to render.
 */
export function useTaskActions(cell: Cell) {
  const { act, toast } = useHive();
  const [dialog, setDialog] = useState<'later' | 'delete' | 'remove' | null>(null);
  useEffect(() => setDialog(null), [cell.id]);
  const finished = FINISHED.includes(cell.status);
  const doRemove = async () => {
    setDialog(null);
    const wasDone = ['merged', 'handed'].includes(cell.status);
    if (await act(() => hive().removeCell(cell.id)))
      toast(wasDone ? 'Taken off the hive. It stays in History.' : 'Removed. It is in History under Removed.', false, {
        label: 'Undo',
        run: () => void act(() => hive().restoreCell(cell.id), 'Put back where it was.')
      });
  };
  const actions = {
    canLater: !finished,
    canRemove: !isRemoved(cell) && !cell.hidden && cell.status !== 'cancelled',
    canRestore: isRemoved(cell) || !!cell.hidden,
    later: () => setDialog('later'),
    remove: () => (cell.status === 'running' ? setDialog('remove') : void doRemove()),
    del: () => setDialog('delete'),
    restore: () => act(() => hive().restoreCell(cell.id), isRemoved(cell) ? 'Restored: it is back where it was.' : 'Back on the hive.'),
    bringBack: () => act(() => hive().bringBack(cell.id), 'Brought back.')
  };
  const dialogs = (
    <>
      {dialog === 'later' && <LaterDialog cell={cell} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && <DeleteDialog cells={[cell]} onClose={() => setDialog(null)} />}
      {dialog === 'remove' && (
        <Modal title="Remove this task from the hive?" onClose={() => setDialog(null)}>
          <p>A bee is working on it. Removing stops it now.</p>
          <p className="small muted">It keeps its conversation and its work, and goes to History under Removed. Restore puts it back where it was.</p>
          <div className="row">
            <button className="btn primary" onClick={doRemove}>
              Stop and remove
            </button>
            <button className="btn" onClick={() => setDialog(null)} autoFocus>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
  return { actions, dialogs, dialogOpen: !!dialog };
}

/** The ⋯ menu in a task's header: Later, Remove or Restore, Delete for good, and the PDF. */
export function TaskMenu({ cell, a, extra }: { cell: Cell; a: ReturnType<typeof useTaskActions>['actions']; extra?: { label: string; run: () => void }[] }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof MouseEvent && (e.target as HTMLElement).closest('.tmenu')) return;
      setOpen(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);
  const items: { label: string; key?: string; run: () => void; danger?: boolean }[] = [
    ...(a.canLater ? [{ label: cell.later ? 'Change when it comes back…' : 'Do it later…', key: 'L', run: a.later }] : []),
    ...(cell.later ? [{ label: 'Bring back now', run: a.bringBack }] : []),
    ...(a.canRestore ? [{ label: isRemoved(cell) ? 'Restore' : 'Put back on the hive', run: a.restore }] : []),
    ...(a.canRemove ? [{ label: ['merged', 'handed'].includes(cell.status) ? 'Take off the hive' : 'Remove from the hive', run: a.remove }] : []),
    ...(extra ?? []),
    { label: 'Delete for good…', key: 'Del', run: a.del, danger: true }
  ];
  return (
    <div className="tmenu">
      <button className="iconbtn tmenu-btn" aria-label="More for this task" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title="More: later, remove, delete" data-whatsnew="task-menu">
        ⋯
      </button>
      {open && (
        <div className="tmenu-list" role="menu">
          {items.map((i) => (
            <button
              key={i.label}
              role="menuitem"
              className={i.danger ? 'danger' : ''}
              onClick={() => {
                setOpen(false);
                i.run();
              }}
            >
              <span className="grow">{i.label}</span>
              {i.key && <kbd>{i.key}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export { laterLabel };
