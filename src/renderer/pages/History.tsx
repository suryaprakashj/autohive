import { useEffect, useRef, useState } from 'react';
import { cellLabel, hive, isRemoved, money, STATUS, useHive } from '../api';
import { DeleteDialog } from '../TaskActions';
import { TaskView } from '../TaskView';

export function HistoryPage() {
  const { state, act, focusCell, go } = useHive();
  const [sel, setSel] = useState<string | null>(focusCell === 'search' ? null : focusCell);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Ctrl+K: straight into the search box.
    if (focusCell === 'search') searchRef.current?.focus();
    else if (focusCell) setSel(focusCell);
  }, [focusCell]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Set<string> | null>(null);
  useEffect(() => {
    // Search in the background as you type: titles, work items, files, the bees' answers, your notes.
    if (!q.trim()) return setHits(null);
    const t = setTimeout(() => void hive().searchHistory(q).then((ids) => setHits(new Set(ids))).catch(() => setHits(new Set())), 200);
    return () => clearTimeout(t);
  }, [q, state.cells.length]);
  const all = [...state.cells].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const removedCount = all.filter(isRemoved).length;
  const [only, setOnly] = useState<'all' | 'removed'>('all');
  useEffect(() => {
    if (!removedCount) setOnly('all');
  }, [removedCount]);
  const cells = (hits ? all.filter((c) => hits.has(c.id)) : all).filter((c) => only === 'all' || isRemoved(c));
  // Several at once: tick them, then Delete (or the Delete key) or Restore.
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const tickedCells = cells.filter((c) => ticked.has(c.id));
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const tick = (id: string, on: boolean) => setTicked((t) => {
    const n = new Set(t);
    if (on) n.add(id);
    else n.delete(id);
    return n;
  });
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const box = t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'checkbox';
      if (e.key !== 'Delete' || !tickedCells.length || (!box && /INPUT|TEXTAREA|SELECT/.test(t.tagName)) || document.querySelector('.modal-back')) return;
      e.preventDefault();
      setDeleting(tickedCells.map((c) => c.id));
    };
    // Before the open task's own Delete key.
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  });
  const restoreTicked = async () => {
    const list = tickedCells.filter((c) => isRemoved(c) || c.hidden);
    if (await act(async () => {
      for (const c of list) await hive().restoreCell(c.id);
    }, list.length === 1 ? 'Restored.' : `Restored ${list.length} tasks.`)) setTicked(new Set());
  };
  const cur = cells.find((c) => c.id === sel);
  const total = all.reduce((s, c) => s + c.costUsd, 0);
  const done = all.filter((c) => c.status === 'merged').length;
  const anyPr = cells.some((c) => c.prUrl);
  const anyWi = cells.some((c) => c.workItemId);

  return (
    <>
      <div className="head">
        <div>
          <h1>History</h1>
          <p>
            {all.length} {all.length === 1 ? 'cell' : 'cells'} so far, {done} done · {money(total)} of Claude usage in all.
          </p>
        </div>
      </div>
      {all.length > 0 && (
        <div className="searchbox">
          <input
            ref={searchRef}
            className="input grow"
            type="search"
            placeholder="Search: work item, file, procedure or any word (e.g. USP_Notification_User)"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search history (Ctrl+K)"
          />
          {q && (
            <span className="small muted" style={{ whiteSpace: 'nowrap' }}>
              {hits ? `${cells.length} found` : 'Searching…'}
            </span>
          )}
        </div>
      )}
      {(removedCount > 0 || tickedCells.length > 0) && (
        <div className="row hist-bar">
          {removedCount > 0 && (
            <div className="seg-pills" role="tablist" aria-label="Show" data-whatsnew="history-select">
              <button role="tab" aria-selected={only === 'all'} className={`chip pick${only === 'all' ? ' on' : ''}`} onClick={() => setOnly('all')}>
                All
              </button>
              <button role="tab" aria-selected={only === 'removed'} className={`chip pick${only === 'removed' ? ' on' : ''}`} onClick={() => setOnly('removed')}>
                Removed · {removedCount}
              </button>
            </div>
          )}
          <span className="grow" />
          {tickedCells.length > 0 && (
            <>
              <span className="small">{tickedCells.length} selected</span>
              {tickedCells.some((c) => isRemoved(c) || c.hidden) && (
                <button className="btn small" onClick={restoreTicked}>
                  Restore
                </button>
              )}
              <button className="btn small danger" onClick={() => setDeleting(tickedCells.map((c) => c.id))}>
                Delete for good…
              </button>
              <button className="linkbtn small" onClick={() => setTicked(new Set())}>
                Clear
              </button>
            </>
          )}
        </div>
      )}
      {cells.length > 0 && !cur && <p className="small muted" style={{ marginTop: -10 }}>Click a task to see its story. Tick several to delete or restore them together.</p>}
      {!all.length ? (
        <div className="empty">Finished work shows up here.</div>
      ) : !cells.length ? (
        <div className="empty">Nothing matches “{q}”.</div>
      ) : (
        <div className={`split master${cur ? ' has-detail' : ''}`}>
          <div className="left">
            <table className="list history">
              <thead>
                <tr>
                  <th className="c-tick">
                    <input
                      type="checkbox"
                      aria-label="Select all shown"
                      checked={cells.length > 0 && tickedCells.length === cells.length}
                      onChange={(e) => setTicked(e.target.checked ? new Set(cells.map((c) => c.id)) : new Set())}
                    />
                  </th>
                  {anyWi && <th className="c-item">Work item</th>}
                  <th>Task</th>
                  <th className="c-status">Status</th>
                  <th className="c-cost">Cost</th>
                  {anyPr && <th className="c-pr">Pull request</th>}
                </tr>
              </thead>
              <tbody>
                {cells.map((c) => (
                  <tr key={c.id} className={`${c.id === sel ? 'on' : ''}${ticked.has(c.id) ? ' ticked' : ''}`} onClick={() => setSel(c.id)}>
                    <td className="c-tick" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select ${c.title}`} checked={ticked.has(c.id)} onChange={(e) => tick(c.id, e.target.checked)} />
                    </td>
                    {anyWi && <td className="c-item">{cellLabel(c) || <span className="muted">—</span>}</td>}
                    <td>
                      <button className="linkbtn title" aria-pressed={c.id === sel} onClick={(e) => (e.stopPropagation(), setSel(c.id))}>
                        {c.title}
                      </button>
                      <div className="small muted">{new Date(c.createdAt).toLocaleDateString()}</div>
                    </td>
                    <td className="c-status">
                      <span className="chip" style={{ background: isRemoved(c) ? 'var(--st-cancelled)' : STATUS[c.status].color }}>{isRemoved(c) ? 'Removed' : c.later ? 'Later' : STATUS[c.status].label}</span>
                    </td>
                    <td className="c-cost">{money(c.costUsd)}</td>
                    {anyPr && (
                    <td className="c-pr">
                      {c.prUrl ? (
                        <button className="btn small" onClick={() => act(() => hive().openExternal(c.prUrl!))}>
                          Open
                        </button>
                      ) : (
                        <span className="small muted">None</span>
                      )}
                    </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cur && (
            <div className="right wide">
              <button className="btn small back" onClick={() => setSel(null)}>
                ← Back to the list
              </button>
              <TaskView key={cur.id} cell={cur} onClose={() => setSel(null)} onSelect={(id) => (state.cells.find((c) => c.id === id && ['merged', 'handed', 'cancelled'].includes(c.status)) ? setSel(id) : go('hive', id))} />
            </div>
          )}
        </div>
      )}
      {deleting && (
        <DeleteDialog
          cells={state.cells.filter((c) => deleting.includes(c.id))}
          onClose={() => {
            setDeleting(null);
            setTicked(new Set());
          }}
        />
      )}
    </>
  );
}
