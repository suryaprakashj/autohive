import { useEffect, useState } from 'react';
import type { Cell } from '../shared/types';
import { hive, useHive } from './api';
import { Field, Modal } from './components';

/** Facts the bees noticed about the project: you tick the right ones, and they are saved to the project's notes. */
export function LearnedBox({ cell }: { cell: Cell }) {
  const { state, act } = useHive();
  const facts = cell.learned ?? [];
  const [keep, setKeep] = useState<Set<number>>(() => new Set(facts.map((_, i) => i)));
  const project = state.projects.find((p) => p.id === cell.projectId);
  if (!facts.length || !['honey', 'merged', 'handed'].includes(cell.status)) return null;
  const toggle = (i: number) =>
    setKeep((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  return (
    <div className="learned" aria-label="What the bees learned">
      <b className="small">The bees learned this about {project?.name ?? 'the project'}. Save it for future tasks?</b>
      {facts.map((f, i) => (
        <label key={i} className="check small" style={{ alignItems: 'flex-start' }}>
          <input type="checkbox" checked={keep.has(i)} onChange={() => toggle(i)} />
          <span style={{ overflowWrap: 'anywhere' }}>{f}</span>
        </label>
      ))}
      <div className="row">
        <button className="btn small primary" disabled={!keep.size} onClick={() => act(() => hive().saveLearned(cell.id, facts.filter((_, i) => keep.has(i))), `Saved to ${project?.name ?? 'the project'}'s notes.`)}>
          Save {keep.size} to the project
        </button>
        <button className="btn small" onClick={() => act(() => hive().saveLearned(cell.id, []), 'Not saved.')}>
          Not now
        </button>
      </div>
    </div>
  );
}

/** The task reached its usage limit per task: allow one more limit's worth. */
export function CostLimitButton({ cell }: { cell: Cell }) {
  const { state, act } = useHive();
  if (cell.status !== 'escalated' || !/limit of \$/.test(cell.note ?? '')) return null;
  const more = Math.max(state.config.maxCostPerTaskUsd ?? 0, 0.5);
  return (
    <button className="btn primary" onClick={() => act(() => hive().allowMoreCost(cell.id), 'The task carries on.')}>
      Allow ${more.toFixed(2)} more
    </button>
  );
}

/** Earlier tasks of the same project that mention the same code. Click one to open it in History. */
export function RelatedTasks({ cell }: { cell: Cell }) {
  const { go } = useHive();
  const [list, setList] = useState<{ id: string; title: string; why: string }[]>([]);
  useEffect(() => {
    void hive()
      .relatedTasks(cell.id)
      .then(setList)
      .catch(() => setList([]));
  }, [cell.id]);
  if (!list.length) return null;
  return (
    <div className="col" style={{ gap: 4 }}>
      <b className="small">Related past tasks</b>
      {list.map((r) => (
        <button key={r.id} className="linkbtn small" style={{ fontWeight: 600 }} onClick={() => go('history', r.id)}>
          {r.title} <span className="muted" style={{ fontWeight: 400 }}>· {r.why}</span>
        </button>
      ))}
    </div>
  );
}

/** TFVC: park the bees' changes in a shelveset for review. Only when you click; nothing is checked in. */
export function ShelveButton({ cell }: { cell: Cell }) {
  const { state, act } = useHive();
  const project = state.projects.find((p) => p.id === cell.projectId);
  const [open, setOpen] = useState(false);
  const base = `AutoHive ${cell.workItemId ? '#' + cell.workItemId + ' ' : ''}${cell.title}`.replace(/[\\/:<>|"?*;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64);
  const [name, setName] = useState(base);
  const [comment, setComment] = useState(`Changes made by AutoHive bees for ${cell.workItemId ? 'work item #' + cell.workItemId : cell.title}. Not checked in.`);
  const [busy, setBusy] = useState(false);
  if (project?.vcs !== 'tfvc' || cell.workMode !== 'direct' || !cell.baseRef || !['honey', 'escalated', 'handed', 'approval'].includes(cell.status)) return null;
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}>
        Shelve for review
      </button>
      {open && (
        <Modal title="Shelve for review" onClose={() => !busy && setOpen(false)}>
          <p className="muted">
            Saves a copy of the bees’ changes on TFS as a shelveset under your name, so your lead can open it in Visual Studio (Pending Changes → Actions → Find Shelvesets). Your folder
            stays exactly as it is. Nothing is checked in. New files are added as pending adds first.
          </p>
          {!!cell.shelvesets?.length && <p className="small">Already shelved: {cell.shelvesets.map((s) => s.name).join(', ')}.</p>}
          <Field label="Shelveset name" hint="Without \ / : < > | &quot; ? * ;  A shelveset with the same name is replaced.">
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Comment">
            <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
          </Field>
          <div className="row">
            <button
              className="btn primary"
              disabled={busy || !name.trim()}
              onClick={async () => {
                setBusy(true);
                const ok = await act(() => hive().shelve(cell.id, name, comment), `Shelveset "${name.trim()}" created. Nothing was checked in.`);
                setBusy(false);
                if (ok) setOpen(false);
              }}
            >
              {busy ? 'Shelving…' : 'Shelve'}
            </button>
            <button className="btn" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

/**
 * Why a task stopped, in one line, with the one thing to do next to it. The full explanation is
 * folded below (Details).
 */
export function StopLine({ cell, compact }: { cell: Cell; compact?: boolean }) {
  const { state, act, go, toast } = useHive();
  const [open, setOpen] = useState(false);
  if (cell.status !== 'escalated') return null;
  const why = cell.stop?.why ?? cell.note ?? 'A bee is stuck and needs you.';
  const action = cell.stop?.action ?? 'retry';
  const more = Math.max(state.config.maxCostPerTaskUsd ?? 0, 0.5);
  const button = (() => {
    switch (action) {
      case 'continue':
        return { label: 'Continue', run: () => act(() => hive().retry(cell.id, ''), 'The bee carries on where it stopped.') };
      case 'allowMore':
        return { label: `Allow $${more.toFixed(2)} more`, run: () => act(() => hive().allowMoreCost(cell.id), 'The task carries on.') };
      case 'checkout':
        return {
          label: 'Check out and retry',
          run: async () => {
            try {
              const r = await hive().checkoutAndRetry(cell.id);
              toast(r.message, !r.ok);
            } catch (e) {
              toast((e as Error).message, true);
            }
          }
        };
      case 'installGit':
        return { label: 'Install Git for Windows', run: () => void hive().openExternal('https://git-scm.com/download/win') };
      case 'settings':
        return { label: 'Open Settings', run: () => go('settings') };
      case 'takeOver':
        return { label: 'Take over', run: () => act(() => hive().takeOver(cell.id), 'The task is yours now.') };
      default:
        return { label: 'Retry', run: () => act(() => hive().retry(cell.id, ''), 'The bees try again.') };
    }
  })();
  const more2 = cell.note && cell.note.trim() !== why.trim();
  return (
    <div className="stop-line" role="status">
      <div className="stop-row">
        <span className="stop-icon" aria-hidden>
          !
        </span>
        <b className="stop-why">{why}</b>
        <button className={`btn ${compact ? 'small' : ''} primary`} onClick={() => void button.run()}>
          {button.label}
        </button>
      </div>
      {more2 && (
        <>
          <button className="linkbtn small" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide details ▲' : 'Details ▼'}
          </button>
          {open && <p className="small stop-detail">{cell.note}</p>}
        </>
      )}
    </div>
  );
}
