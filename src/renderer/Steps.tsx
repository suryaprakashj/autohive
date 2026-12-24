import { useEffect, useState } from 'react';
import type { Cell, StepDetail } from '../shared/types';
import { BeeOutput } from './BeeOutput';
import { hive, money, useHive } from './api';
import { Markdown, Modal } from './components';
import { CopyPlanButton, RedoStep } from './Next';

/** A short label for your decision on a bee's step ("You chose Option D"). */
export function decisionTag(cell: Cell, runIds: string[]): string {
  const d = (cell.decisions ?? []).filter((x) => x.runId && runIds.includes(x.runId)).at(-1);
  if (!d) return '';
  if (d.kind === 'option') return `You chose ${d.text.replace(/:.*/, '').replace(/\..*/, '')}`;
  return { approved: 'You approved', answer: 'You answered', changes: 'You asked for changes', hint: 'You gave a hint', fix: 'You chose: fix it', 'no-code': 'You chose: no code change', option: '' }[d.kind];
}

/** Everything about one bee's step: its full answer (every round), your decisions and replies, and its rules. */
export function StepDetails({ cell, beeId, label }: { cell: Cell; beeId: string; label: string }) {
  const [steps, setSteps] = useState<StepDetail[] | null>(null);
  const [full, setFull] = useState<StepDetail | null>(null);
  useEffect(() => {
    void hive()
      .cellSteps(cell.id)
      .then((all) => setSteps(all.filter((x) => x.beeId === beeId)))
      .catch(() => setSteps([]));
  }, [cell.id, beeId, cell.updatedAt]);
  if (!steps) return <p className="small muted">Loading…</p>;
  if (!steps.length) return <p className="small muted">Nothing saved for this step.</p>;
  const isPlan = /planner|lead-plan/.test(beeId);
  const live = steps.filter((x) => !x.dropped);
  const lastPlan = isPlan ? live.filter((x) => x.output).at(-1) : undefined;
  return (
    <div className="step-details">
      {(lastPlan || cell.status !== 'running') && (
        <div className="row step-actions">
          {lastPlan && <CopyPlanButton cell={cell} answer={lastPlan.output} chosen={lastPlan.decisions.find((d) => d.kind === 'option')?.text ?? null} />}
          {cell.status !== 'running' && <RedoStep cell={cell} beeId={beeId} label={/ bee$/.test(label) ? label : `${label} step`} />}
        </div>
      )}
      {steps.map((x, i) => {
        const chosen = x.decisions.find((d) => d.kind === 'option')?.text ?? null;
        return (
          <div key={x.runId} className={`step-run${x.dropped ? ' dropped' : ''}`}>
            {x.dropped && <span className="chip light">Set aside (redone or edited)</span>}
            <div className="row small muted" style={{ justifyContent: 'space-between' }}>
              <span>
                {steps.length > 1 ? `Round ${i + 1} · ` : ''}
                {new Date(x.startedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                {x.endedAt ? `–${new Date(x.endedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''} · {money(x.costUsd)}
              </span>
              {x.output.length > 1500 && (
                <button className="linkbtn" onClick={() => setFull(x)}>
                  Open full output
                </button>
              )}
            </div>
            {x.output ? (
              <div className="step-output">
                <BeeOutput text={x.output} chosen={chosen} sketch={{ cellId: cell.id, runId: x.runId }} />
              </div>
            ) : (
              <p className="small muted">{x.summary || 'No written answer.'}</p>
            )}
            {x.decisions.map((d, k) => (
              <div key={k} className="step-decision">
                <b>
                  {d.kind === 'option' ? '✓ You chose' : d.kind === 'answer' ? 'You answered' : d.kind === 'changes' ? 'You asked for changes' : d.kind === 'fix' ? 'You decided' : d.kind === 'no-code' ? 'You decided' : d.kind === 'hint' ? 'Your hint' : 'You approved'}
                </b>{' '}
                <span className="small muted">{new Date(d.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{d.text}</div>
              </div>
            ))}
            {x.replies
              .filter((m) => !x.decisions.some((d) => d.kind === 'answer' && d.text === m.text))
              .map((m) => (
                <div key={m.id} className="step-decision">
                  <b>Your reply</b>
                  <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>
                </div>
              ))}
            {x.rules.length > 0 && (
              <details className="small">
                <summary>Rules it was given ({x.rules.length})</summary>
                <ul>
                  {x.rules.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        );
      })}
      {full && (
        <Modal title={`${full.beeName} bee: full output`} onClose={() => setFull(null)}>
          <div className="full-output">
            <BeeOutput text={full.output} chosen={full.decisions.find((d) => d.kind === 'option')?.text ?? null} sketch={{ cellId: cell.id, runId: full.runId }} />
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Download the task as a one- or two-page PDF for the team. */
export function ReportButton({ cell }: { cell: Cell }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}>
        Download PDF
      </button>
      {open && <ReportModal cell={cell} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ReportModal({ cell, onClose }: { cell: Cell; onClose: () => void }) {
  const { toast } = useHive();
  const [cost, setCost] = useState(false);
  const [busy, setBusy] = useState('');
  const [report, setReport] = useState<string | null>(cell.report ?? null);
  const write = async (again: boolean) => {
    setBusy('Writing the summary from the bees’ work… (about half a minute)');
    try {
      setReport(await hive().taskReport(cell.id, again));
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy('');
    }
  };
  const download = async () => {
    setBusy(report ? 'Making the PDF…' : 'Writing the summary, then making the PDF…');
    try {
      const f = await hive().downloadReport(cell.id, cost);
      if (f) {
        toast(`Saved: ${f}`);
        onClose();
      }
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal title="Task summary (PDF)" onClose={onClose}>
      <p className="muted">
        A short summary anyone can read: {cell.isBug === false ? 'the requirement, the options considered, the chosen approach, the solution and the testing' : 'the bug, its root cause, how it was confirmed, the solution and the testing'}, plus your decisions and the files changed.
      </p>
      {report ? (
        <div className="card report-preview">
          <Markdown text={report} />
        </div>
      ) : (
        <p className="small muted">The first time, a quick Claude model (Haiku) writes it from the bees’ saved work. It is kept, so later downloads are instant.</p>
      )}
      <label className="check">
        <input type="checkbox" checked={cost} onChange={(e) => setCost(e.target.checked)} />
        Include the Claude usage cost ({money(cell.costUsd)})
      </label>
      {busy && <p className="small">{busy}</p>}
      <div className="row">
        <button className="btn primary" disabled={!!busy} onClick={download}>
          {report ? 'Download PDF' : 'Write and download PDF'}
        </button>
        {!report && (
          <button className="btn" disabled={!!busy} onClick={() => write(false)}>
            Write it first, let me read it
          </button>
        )}
        {report && (
          <button className="btn" disabled={!!busy} onClick={() => write(true)}>
            Write it again
          </button>
        )}
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

