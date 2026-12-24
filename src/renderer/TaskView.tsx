import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Bee, Cell, Decision, Run, ThreadMessage } from '../shared/types';
import { lineFor } from '../shared/types';
import { parseChecks, parseOptions } from '../main/bees';
import { ACTIVE, cellLabel, currentBee, duration, hhmm, hive, isRemoved, laterLabel, money, needsYou, plannedAhead, STATUS, timeline, timesLabel, useHive } from './api';
import { AttachArea, AttachmentList, Modal, type PendingFile } from './components';
import { BeeOutput, CheckCard } from './BeeOutput';
import { ChangesModal } from './Changes';
import { AccessCards, editable, EditBubble, LevelLine, YouBubble } from './Chat';
import { GetLatestButton } from './GetLatest';
import { LearnedBox, RelatedTasks, ShelveButton, StopLine } from './Extras';
import { AttachmentInsights } from './Insights';
import { AskPanel, CheckinComment, CopyPlanButton, GiveTo, RuleOffer } from './Next';
import { ReportModal, StepDetails } from './Steps';
import { LimitsBox } from './Thread';
import { TaskMenu, useTaskActions } from './TaskActions';

const FINISHED = ['merged', 'handed', 'cancelled'];
const when = (at: string) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fileOf = (r: Run) => r.outputFile?.split(/[\\/]/).pop() ?? '';

/** "Lead bee · Plan", "Planner bee". */
function beeTitle(beeId: string, bees: Bee[], fallback?: string): string {
  const b = bees.find((x) => x.id === beeId);
  if (!b) return fallback ? (/ bee\b/.test(fallback) ? fallback : `${fallback.replace(/ \((.*)\)$/, ' · $1')} bee`.replace(/ · (.*) bee$/, ' bee · $1')) : 'Bee';
  return b.step ? `${b.name} bee · ${b.step}` : `${b.name} bee`;
}

/** What the step's answer is called: "the plan", "the root cause". */
function answerWord(beeId: string, bees: Bee[]): string {
  const b = bees.find((x) => x.id === beeId);
  const key = `${b?.step ?? b?.name ?? ''}`.toLowerCase();
  if (/plan/.test(key)) return 'plan';
  if (/investig|triage/.test(key)) return 'root cause';
  if (/understand|analys/.test(key)) return 'requirement';
  if (/code/.test(key)) return 'fix';
  if (/test/.test(key)) return 'tests';
  if (/review/.test(key)) return 'review';
  return 'answer';
}

/** The answers the bees wrote for the task's steps (not chat replies, not set aside, not your questions). */
function stepAnswers(cell: Cell, runs: Run[]): Run[] {
  return runs.filter((r) => r.cellId === cell.id && !r.chat && !r.dropped && !r.ask && r.outputFile && r.endedAt && r.outcome !== 'stopped').sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** Reads the bees' saved answers for a set of runs (they never change once written). */
function useOutputs(cellId: string, runs: Run[]): Record<string, string> {
  const key = runs.map((r) => r.id).join(',');
  const [map, setMap] = useState<Record<string, string>>({});
  useEffect(() => {
    let off = false;
    const missing = runs.filter((r) => map[r.id] === undefined);
    if (!missing.length) return;
    void Promise.all(missing.map((r) => hive().readOutput(cellId, fileOf(r)).then((t) => [r.id, t] as const, () => [r.id, ''] as const))).then((list) => {
      if (!off) setMap((m) => ({ ...m, ...Object.fromEntries(list) }));
    });
    return () => {
      off = true;
    };
  }, [cellId, key]);
  return map;
}

type Item =
  | { k: 'task'; at: string }
  | { k: 'answer'; at: string; run: Run }
  | { k: 'msg'; at: string; m: ThreadMessage; run?: Run }
  | { k: 'decision'; at: string; d: Decision };

/** The conversation: the task, the bees' answers, your messages and your decisions, in order. */
function compose(cell: Cell, answers: Run[], runs: Run[]): Item[] {
  const items: Item[] = [{ k: 'task', at: cell.createdAt }];
  for (const r of answers) items.push({ k: 'answer', at: r.endedAt ?? r.startedAt, run: r });
  const chats = runs.filter((r) => r.cellId === cell.id && r.chat && !r.dropped && r.endedAt);
  const inAnswer = (at: string) => answers.some((r) => !r.restoredFrom && at >= r.startedAt && Date.parse(at) <= Date.parse(r.endedAt!) + 15_000);
  for (const m of cell.thread ?? []) {
    // The bee's messages that are its step answers are shown once, as the answer.
    if (m.from === 'bee' && inAnswer(m.at)) continue;
    const run = m.from === 'bee' ? chats.find((r) => m.at >= r.startedAt && Date.parse(m.at) <= Date.parse(r.endedAt!) + 15_000) : undefined;
    items.push({ k: 'msg', at: m.at, m, run });
  }
  if (!(cell.thread ?? []).length && cell.question && cell.status === 'question' && !answers.length) items.push({ k: 'msg', at: cell.updatedAt, m: { id: 'q', at: cell.updatedAt, from: 'bee', text: cell.question } });
  const said = new Set((cell.thread ?? []).filter((m) => m.from === 'you').map((m) => m.text.trim()));
  for (const d of cell.decisions ?? []) if (d.kind !== 'answer' && !(d.kind === 'changes' && said.has(d.text.trim()))) items.push({ k: 'decision', at: d.at, d });
  return items.sort((a, b) => (a.k === 'task' ? -1 : b.k === 'task' ? 1 : a.at.localeCompare(b.at)));
}

/** Scroll the panel the task view sits in (not the whole page) so the element's top shows. */
function scrollPanelTo(el: HTMLElement | null) {
  if (!el) return;
  let p = el.parentElement;
  while (p && !(p.scrollHeight > p.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
  if (!p || p.classList.contains('main')) return;
  const head = el.closest('.tv')?.querySelector<HTMLElement>('.tv-head');
  const top = el.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop - 12 - (head?.offsetHeight ?? 0);
  p.scrollTop = Math.max(0, top);
}

/**
 * The panel the task view sits in scrolls by itself and ends at the bottom of the window, so the
 * decision bar is always in view (when the panel sticks beside a list; stacked, the page scrolls).
 */
function useFitPanel(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const panel = ref.current?.parentElement;
    const main = panel?.closest('.main') as HTMLElement | null;
    if (!panel || !main) return;
    const fit = () => {
      if (getComputedStyle(panel).position !== 'sticky') return void (panel.style.maxHeight = '');
      const top = Math.max(0, panel.getBoundingClientRect().top - main.getBoundingClientRect().top);
      panel.style.maxHeight = `${Math.max(320, main.clientHeight - top - 16)}px`;
    };
    fit();
    main.addEventListener('scroll', fit, { passive: true });
    window.addEventListener('resize', fit);
    return () => {
      main.removeEventListener('scroll', fit);
      window.removeEventListener('resize', fit);
      panel.style.maxHeight = '';
    };
  }, []);
}

/** The next task waiting for you after this one (Next waiting, Ctrl+.). */
export function nextWaiting(cells: Cell[], afterId?: string): Cell | undefined {
  const list = cells.filter(needsYou).sort((a, b) => (a.waitingSince ?? a.updatedAt).localeCompare(b.waitingSince ?? b.updatedAt));
  const i = list.findIndex((c) => c.id === afterId);
  return list.slice(i + 1).find((c) => c.id !== afterId) ?? list.find((c) => c.id !== afterId);
}

/**
 * One task, the same on the Hive, the Inbox and History: a header with the steps, one
 * conversation like a Claude chat, and a decision bar pinned at the bottom that says what you
 * decide.
 */
export function TaskView({ cell, onClose, onSelect }: { cell: Cell; onClose?: () => void; onSelect?: (id: string) => void }) {
  const { state, go } = useHive();
  // The Lead's steps count as bees here, only for names like "Lead bee · Plan".
  const named = useMemo(() => [...lineFor(cell, state.bees), ...state.bees], [state.bees, cell]);
  const { actions, dialogs, dialogOpen } = useTaskActions(cell);
  const answers = useMemo(() => stepAnswers(cell, state.runs), [cell.id, state.runs]);
  const outputs = useOutputs(cell.id, answers);
  const line = lineFor(cell, state.bees);
  const stageBee = currentBee(cell, state.bees);
  const latest = useMemo(() => {
    if (cell.status === 'honey' || (cell.status === 'approval' && cell.approvalKind === 'push')) return answers.at(-1);
    return [...answers].reverse().find((r) => r.beeId === stageBee?.id && (r.stage === undefined || r.stage === cell.stageIndex));
  }, [answers, stageBee?.id, cell.stageIndex, cell.status]);
  const latestText = latest ? outputs[latest.id] ?? '' : '';
  const waitingOnPlan = cell.status === 'approval' && !['push', 'rootcause', 'quickfix'].includes(cell.approvalKind ?? '');
  const options = waitingOnPlan ? parseOptions(latestText) : [];
  const [pick, setPick] = useState<string | null>(null);
  useEffect(() => setPick(null), [cell.id, latest?.id]);
  const chosen = pick ?? options.find((o) => o.recommended)?.name ?? null;
  // Checks to run (the bee's latest round, while it waits for your answer).
  const thread = cell.thread ?? [];
  const lastMsg = thread.at(-1);
  const checks = cell.status === 'question' ? parseChecks(lastMsg?.from === 'bee' ? lastMsg.text : latestText) : [];
  const [results, setResults] = useState<Record<string, string>>({});
  const [skipped, setSkipped] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setResults({});
    setSkipped({});
  }, [cell.id, lastMsg?.id]);
  const [editing, setEditing] = useState<string | null>(null);
  const [stepOpen, setStepOpen] = useState<{ beeId: string; name: string } | null>(null);
  const [diff, setDiff] = useState<{ old: Run; now: Run } | null>(null);
  const [report, setReport] = useState(false);
  const items = useMemo(() => compose(cell, answers, state.runs), [cell, answers, state.runs]);
  const latestRef = useRef<HTMLDivElement>(null);
  const shown = useRef('');
  useLayoutEffect(() => {
    // Open at the latest answer, like a chat; again when a new answer comes in.
    const key = `${cell.id}:${latest?.id ?? ''}:${latestText ? 1 : 0}`;
    if (shown.current === key) return;
    shown.current = key;
    scrollPanelTo(latestRef.current);
  });
  const rootRef = useRef<HTMLElement>(null);
  useFitPanel(rootRef);
  const next = nextWaiting(state.cells, cell.id);
  const goNext = () => {
    if (!next) return;
    if (onSelect) onSelect(next.id);
    else go('inbox', next.id);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.defaultPrevented || dialogOpen || document.querySelector('.modal-back')) return;
      if (e.key === '.' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        goNext();
        return;
      }
      const t = e.target as HTMLElement;
      if (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.key === 'l' || e.key === 'L') && actions.canLater) {
        e.preventDefault();
        actions.later();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        actions.del();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const groupOf = (r: Run) => `${r.beeId}:${r.stage ?? ''}`;
  /** Earlier versions: an answer later replaced by a chat update or by a version you went back to. */
  const replaced = (r: Run) => answers.some((x) => x.startedAt > r.startedAt && groupOf(x) === groupOf(r) && (x.updated || x.restoredFrom));
  const prevOf = (r: Run) => [...answers].reverse().find((x) => x.startedAt < r.startedAt && groupOf(x) === groupOf(r) && x.id !== r.restoredFrom);
  const canUse = (r: Run) => ['approval', 'question', 'escalated', 'honey'].includes(cell.status) && r.id !== latest?.id && groupOf(r) === (latest ? groupOf(latest) : '') && !r.chat;

  const s = STATUS[cell.status];
  const removed = isRemoved(cell);
  const chip = cell.later ? { label: 'Later', color: 'var(--wait)' } : removed ? { label: 'Removed', color: 'var(--st-cancelled)' } : { label: plannedAhead(cell) ? 'Planned, waiting' : s.label, color: s.color };
  const steps = timeline(cell, state.bees, state.runs);

  return (
    <section ref={rootRef} className={`tv${cell.later ? ' is-later' : ''}`} aria-label={`Task: ${cell.title}`}>
      <header className="tv-head">
        <div className="row tv-top">
          <span className="chip" style={{ background: chip.color }}>
            {cell.later ? '🕒 ' : ''}
            {chip.label}
          </span>
          <span className="small muted grow tv-meta">{[cell.kind, cellLabel(cell), money(cell.costUsd), timesLabel(cell, state.runs)].filter(Boolean).join(' · ')}</span>
          <TaskMenu cell={cell} a={actions} extra={state.runs.some((r) => r.cellId === cell.id && r.outputFile) ? [{ label: 'Download PDF summary…', run: () => setReport(true) }] : []} />
          {onClose && (
            <button className="iconbtn" onClick={onClose} aria-label="Close the task" title="Close">
              ×
            </button>
          )}
        </div>
        <h2 className="tv-title">{cell.title}</h2>
        <nav className="tv-steps" aria-label="Steps" data-whatsnew="task-view">
          {steps.map((st, i) => {
            const short = st.name.includes(' · ') ? st.name.split(' · ').pop()! : st.name.replace(/ bee$/, '');
            const can = !!st.beeId && state.runs.some((r) => r.cellId === cell.id && r.beeId === st.beeId);
            const icon = st.state === 'done' ? '✓' : st.state === 'now' ? '●' : st.state === 'stuck' ? '●' : '○';
            const sub = st.state === 'now' ? 'now' : st.state === 'stuck' ? (st.waited ? `waited ${st.waited}` : 'waiting for you') : st.time;
            return (
              <button
                key={i}
                className={`step-pill ${st.state}`}
                disabled={!can}
                onClick={() => can && setStepOpen({ beeId: st.beeId!, name: st.name })}
                title={`${st.name}: ${st.text}${st.took ? ` · took ${st.took}` : ''}${st.waited ? ` · waited ${st.waited} for you` : ''}`}
              >
                <span className="sp-icon" aria-hidden>
                  {icon}
                </span>
                <span className="sp-name">{short}</span>
                {sub && <span className="sp-sub">{sub}</span>}
              </button>
            );
          })}
        </nav>
      </header>

      <TaskInfo cell={cell} />

      <div className="conv" aria-label="Conversation with the bees">
        {items.map((it) => {
          if (it.k === 'task') return <TaskMessage key="task" cell={cell} />;
          if (it.k === 'decision') return <DecisionLine key={`d${it.at}${it.d.kind}`} d={it.d} cell={cell} runs={state.runs} bees={named} />;
          if (it.k === 'msg') {
            const m = it.m;
            if (m.from === 'you')
              return editing === m.id ? (
                <EditBubble key={m.id} m={m} cell={cell} onDone={() => setEditing(null)} />
              ) : (
                <YouBubble key={m.id} m={m} cell={cell} onEdit={editable(m, cell) ? () => setEditing(m.id) : undefined} />
              );
            return <ChatReply key={m.id} m={m} cell={cell} run={it.run} hideChecks={cell.status === 'question' && m.id === lastMsg?.id} />;
          }
          const r = it.run;
          const isLatest = r.id === latest?.id;
          const prev = r.updated || r.restoredFrom ? prevOf(r) : undefined;
          return (
            <div key={r.id} ref={isLatest ? latestRef : undefined}>
              <AnswerMessage
                cell={cell}
                run={r}
                text={outputs[r.id]}
                title={beeTitle(r.beeId, named, r.beeName)}
                word={answerWord(r.beeId, named)}
                old={replaced(r)}
                latest={isLatest}
                onDiff={prev ? () => setDiff({ old: r.restoredFrom ? answers.find((x) => x.id === r.restoredFrom) ?? prev : prev, now: r }) : undefined}
                canUse={canUse(r)}
                pick={isLatest && options.length ? { value: chosen, onPick: setPick } : undefined}
                hideChecks={isLatest && cell.status === 'question'}
              />
            </div>
          );
        })}
        {cell.status === 'question' && <AccessCards cell={cell} />}
        {checks.length > 0 && (
          <div className="msg from-bee in-msg" aria-label="Checks to run">
            <div className="msg-head">
              <span className="msg-who">Checks to run</span>
              <span className="small muted">Paste what you get; skip any you can’t run.</span>
            </div>
            {checks.map((c) => (
              <CheckCard key={c.id} c={c} result={results[c.id]} onResult={(t) => setResults({ ...results, [c.id]: t })} skipped={!!skipped[c.id]} onSkip={(v) => setSkipped({ ...skipped, [c.id]: v })} />
            ))}
          </div>
        )}
        <LiveLine cell={cell} />
        {FINISHED.includes(cell.status) && !removed && state.runs.some((r) => r.cellId === cell.id && !r.ask) && <AskPanel cell={cell} />}
      </div>

      <DecisionBar
        cell={cell}
        line={line}
        latest={latest}
        latestText={latestText}
        chosen={chosen}
        recommended={options.find((o) => o.recommended)?.name}
        hasOptions={options.length > 0}
        checks={checks}
        results={results}
        skipped={skipped}
        onSent={() => {
          setResults({});
          setSkipped({});
        }}
        onEditLast={() => {
          const last = [...thread].reverse().find((m) => editable(m, cell));
          if (!last) return false;
          setEditing(last.id);
          return true;
        }}
        next={next}
        onNext={goNext}
        actions={actions}
        onSelect={onSelect}
      />

      {stepOpen && (
        <Modal title={stepOpen.name} onClose={() => setStepOpen(null)} wide>
          <StepDetails cell={cell} beeId={stepOpen.beeId} label={stepOpen.name.replace(/^.* bee · /, '')} />
        </Modal>
      )}
      {diff && <WhatChanged cell={cell} old={diff.old} now={diff.now} oldText={outputs[diff.old.id] ?? ''} nowText={outputs[diff.now.id] ?? ''} onClose={() => setDiff(null)} />}
      {report && <ReportModal cell={cell} onClose={() => setReport(false)} />}
      {dialogs}
    </section>
  );
}

/** What else there is to know about the task: level, other projects read, branch, conflicts, files, insights. */
function TaskInfo({ cell }: { cell: Cell }) {
  const { act } = useHive();
  const [showChanges, setShowChanges] = useState(false);
  const quickOrRoot = cell.status === 'approval' && ['quickfix', 'rootcause'].includes(cell.approvalKind ?? '');
  return (
    <div className="tv-info">
      {cell.laterAfterStep && <div className="later-line small">🕒 It waits for later when the bee finishes this step.</div>}
      <LevelLine cell={cell} buttons={!quickOrRoot && !cell.later && !isRemoved(cell)} />
      {!!cell.otherReads?.length && <p className="small muted">Also read: {cell.otherReads.map((o) => `${o.name} (${o.files.length} file${o.files.length === 1 ? '' : 's'})`).join(', ')}</p>}
      {cell.branch && (
        <p className="small muted">
          Branch <code style={{ color: 'var(--ink)' }}>{cell.branch}</code>
        </p>
      )}
      {!!cell.conflicts?.length && (
        <div className="notice">
          <b>
            {cell.conflicts.length} conflict{cell.conflicts.length === 1 ? '' : 's'} after sync.
          </b>{' '}
          Your team and the bees changed the same lines. Choose what to keep; the task waits until then.
          <div style={{ marginTop: 8 }}>
            <button className="btn small primary" onClick={() => setShowChanges(true)}>
              Resolve conflicts
            </button>
          </div>
        </div>
      )}
      <AttachmentList cellId={cell.id} items={cell.attachments ?? []} onOpen={(id, f) => act(() => hive().openAttachment(id, f))} onRemove={FINISHED.includes(cell.status) ? undefined : (id, f) => act(() => hive().removeAttachment(id, f))} />
      <AttachmentInsights cell={cell} />
      <RuleOffer cell={cell} />
      <LearnedBox cell={cell} />
      <RelatedTasks cell={cell} />
      {showChanges && <ChangesModal cell={cell} onClose={() => setShowChanges(false)} startWithConflicts />}
    </div>
  );
}

/** The task as you (or the work item) gave it: the first message of the conversation. */
function TaskMessage({ cell }: { cell: Cell }) {
  const [open, setOpen] = useState(false);
  const text = cell.description?.trim() ?? '';
  const long = text.length > 420;
  return (
    <div className="bubble you task-msg">
      <div className="small muted">
        {cell.workItemId ? `Work item #${cell.workItemId}` : 'Your task'} · {when(cell.createdAt)}
      </div>
      <b>{cell.title}</b>
      {text && <div className={`task-text${long && !open ? ' clamped' : ''}`}>{text}</div>}
      {long && (
        <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

/** A bee's answer for its step, labelled like "Lead bee · Plan", with what changed when a chat updated it. */
function AnswerMessage({
  cell,
  run,
  text,
  title,
  word,
  old,
  latest,
  onDiff,
  canUse,
  pick,
  hideChecks
}: {
  cell: Cell;
  run: Run;
  text: string | undefined;
  title: string;
  word: string;
  old: boolean;
  latest: boolean;
  onDiff?: () => void;
  canUse: boolean;
  pick?: { value: string | null; onPick: (n: string) => void };
  hideChecks?: boolean;
}) {
  const { act } = useHive();
  const [open, setOpen] = useState(false);
  const chosen = (cell.decisions ?? []).find((d) => d.runId === run.id && d.kind === 'option')?.text ?? null;
  const folded = old && !open;
  return (
    <article className={`msg from-bee answer${old ? ' old' : ''}${latest ? ' latest' : ''}`} aria-label={`${title}${old ? ', earlier version' : ''}`}>
      <div className="msg-head">
        <span className="msg-who">{title}</span>
        <span className="small muted">
          {hhmm(run.endedAt ?? run.startedAt)}
          {run.costUsd ? ` · ${money(run.costUsd)}` : ''}
        </span>
        {run.updated && <span className="chip badge-upd">Updated the {word} after your chat</span>}
        {run.restoredFrom && <span className="chip light">The earlier version you chose</span>}
        {old && <span className="chip light">Earlier version</span>}
        <span className="grow" />
        {onDiff && (
          <button className="linkbtn small" onClick={onDiff} data-whatsnew="what-changed">
            What changed
          </button>
        )}
        {old && (
          <button className="linkbtn small" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Hide' : 'Read it'}
          </button>
        )}
        {canUse && (
          <button className="btn small" onClick={() => act(() => hive().useVersion(cell.id, run.id), 'This version is the answer again.')}>
            Use this version
          </button>
        )}
      </div>
      {folded ? null : text === undefined ? (
        <p className="small muted">Loading…</p>
      ) : text ? (
        <BeeOutput text={text} chosen={chosen} sketch={{ cellId: cell.id, runId: run.id }} pick={pick} hideChecks={hideChecks} />
      ) : (
        <p className="small muted">{run.summary || 'No written answer.'}</p>
      )}
    </article>
  );
}

/** "Lead bee (plan)" → "Lead bee · Plan", like the step answers. */
function chatWho(bee?: string): string {
  const b = bee ?? 'Bee';
  const m = /^(.*?) bee \((.+)\)$/.exec(b);
  if (m) return `${m[1]} bee · ${m[2][0].toUpperCase()}${m[2].slice(1)}`;
  return / bee\b/.test(b) ? b : `${b} bee`;
}

/** A bee's reply in the chat (an explanation; the step's answer stays as it was). */
function ChatReply({ m, cell, run, hideChecks }: { m: ThreadMessage; cell: Cell; run?: Run; hideChecks?: boolean }) {
  const { act } = useHive();
  const thread = cell.thread ?? [];
  const i = thread.findIndex((x) => x.id === m.id);
  const asked = m.toCoder ? [...thread.slice(0, i)].reverse().find((x) => x.from === 'you')?.text : undefined;
  const latest = i === thread.length - 1;
  return (
    <article className="msg from-bee chat-reply">
      <div className="msg-head">
        <span className="msg-who">{chatWho(m.bee)}</span>
        <span className="small muted">{when(m.at)}</span>
      </div>
      <BeeOutput text={m.text} hideChecks={hideChecks} sketch={run ? { cellId: cell.id, runId: run.id } : undefined} />
      {asked && latest && !['running', 'queued', ...FINISHED].includes(cell.status) && (
        <div className="row to-coder">
          <span className="small muted">This bee can only read. The Coder can make the change you asked for.</span>
          <button className="btn small primary" onClick={() => act(() => hive().sendToCoder(cell.id, asked), 'Sent to the Coder.')}>
            Send to the Coder
          </button>
        </div>
      )}
    </article>
  );
}

/** Your decision, as a line across the conversation. */
function DecisionLine({ d, cell, runs, bees }: { d: Decision; cell: Cell; runs: Run[]; bees: Bee[] }) {
  const run = runs.find((r) => r.id === d.runId);
  const step = run ? beeTitle(run.beeId, bees, run.beeName).replace(/^.* bee · /, '') : d.bee;
  const what =
    d.kind === 'option'
      ? `You chose ${d.text.replace(/[:.].*/s, '')}`
      : d.kind === 'approved'
        ? `You approved the ${step} step`
        : d.kind === 'changes'
          ? 'You asked for changes'
          : d.kind === 'hint'
            ? 'You gave a hint'
            : d.kind === 'fix'
              ? 'You chose: fix it in code'
              : 'You finished it without a code change';
  const extra = d.kind === 'option' ? d.text.replace(/^[^.]*\.\s*/s, '').trim() : d.kind === 'fix' ? d.text.replace(/^Fix it in code\.\s*/, '') : d.kind === 'approved' ? '' : d.text;
  void cell;
  return (
    <div className="msg-line" role="note">
      <span>
        ✓ {what} · {hhmm(d.at)}
      </span>
      {extra && extra !== d.text.replace(/[:.].*/s, '') && <span className="small muted msg-line-note">“{extra.length > 220 ? `${extra.slice(0, 220)}…` : extra}”</span>}
    </div>
  );
}

/** While the bees work: who, on what, and for how long. */
function LiveLine({ cell }: { cell: Cell }) {
  const { state } = useHive();
  if (cell.later || !['running', 'queued'].includes(cell.status)) return null;
  const bee = currentBee(cell, state.bees);
  const run = [...state.runs].reverse().find((r) => r.cellId === cell.id && !r.endedAt);
  const since = run ? duration(Date.now() - Date.parse(run.startedAt)) : '';
  const who = bee ? (bee.step ? `${bee.name} bee · ${bee.step}` : `${bee.name} bee`) : 'The bee';
  const text =
    cell.status === 'running'
      ? `${who} is working${cell.withBees ? ' on your reply' : ''}${since ? ` · ${since}` : ''}${cell.activity ? ` · ${cell.activity.replace(/^\w+ bee(?: \([^)]*\))?: /, '')}` : ''}`
      : plannedAhead(cell)
        ? 'Planned: it waits for the project folder.'
        : cell.withBees
          ? `${who} will work on your reply when a bee is free.`
          : 'Waiting for a free bee.';
  return (
    <div className={`msg live${cell.status === 'running' ? ' on' : ''}`} role="status" aria-live="polite">
      <span className="live-dot" aria-hidden />
      <span>{text}</span>
    </div>
  );
}

/** Old and new side by side: what a chat reply changed in the step's answer. */
function WhatChanged({ cell, old, now, oldText, nowText, onClose }: { cell: Cell; old: Run; now: Run; oldText: string; nowText: string; onClose: () => void }) {
  const { act } = useHive();
  const canGoBack = ['approval', 'question', 'escalated', 'honey'].includes(cell.status);
  return (
    <Modal title="What changed" onClose={onClose} wide>
      <p className="small muted">The earlier version stays readable. Use it again if the chat took a wrong turn.</p>
      <div className="vs">
        <div className="vs-side">
          <div className="vs-label">
            Before · {hhmm(old.endedAt ?? old.startedAt)}
            {canGoBack && (
              <button
                className="btn small"
                onClick={async () => {
                  if (await act(() => hive().useVersion(cell.id, old.id), 'The earlier version is the answer again.')) onClose();
                }}
              >
                Use this version
              </button>
            )}
          </div>
          <BeeOutput text={oldText} fold={false} sketch={{ cellId: cell.id, runId: old.id }} />
        </div>
        <div className="vs-side now">
          <div className="vs-label">After your chat · {hhmm(now.endedAt ?? now.startedAt)}</div>
          <BeeOutput text={nowText} fold={false} sketch={{ cellId: cell.id, runId: now.id }} />
        </div>
      </div>
    </Modal>
  );
}

interface BarProps {
  cell: Cell;
  line: Bee[];
  latest?: Run;
  latestText: string;
  chosen: string | null;
  recommended?: string;
  hasOptions: boolean;
  checks: ReturnType<typeof parseChecks>;
  results: Record<string, string>;
  skipped: Record<string, boolean>;
  onSent: () => void;
  onEditLast: () => boolean;
  next?: Cell;
  onNext: () => void;
  actions: ReturnType<typeof useTaskActions>['actions'];
  onSelect?: (id: string) => void;
}

interface Btn {
  label: string;
  primary?: boolean;
  /** Needs something written in the box. */
  needText?: boolean;
  run: (text: string) => Promise<unknown>;
  ok: string;
  /** Sends attached files first. */
  files?: boolean;
}

/** The decision bar, pinned under the conversation: what you decide now, and the box to write in. */
function DecisionBar(p: BarProps) {
  const { cell, line, latest, latestText, chosen, recommended, checks, results, skipped } = p;
  const { state, act } = useHive();
  const named = [...line, ...state.bees];
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [showChanges, setShowChanges] = useState(false);
  useEffect(() => {
    setText('');
    setFiles([]);
  }, [cell.id]);
  const bee = currentBee(cell, state.bees);
  const direct = cell.workMode === 'direct';
  const hasWork = !!(cell.baseRef || (cell.worktree && !direct));
  const stepName = bee?.step ?? bee?.name ?? 'this';
  const nextBee = line[cell.stageIndex + 1];
  const stageMsgs = (cell.thread ?? []).filter((m) => m.from === 'you' && m.via === 'chat' && (m.stage === undefined || m.stage === cell.stageIndex));
  const talkedSince = latest?.endedAt ? stageMsgs.filter((m) => m.at > latest.endedAt!).length : 0;
  const answered = checks.filter((c) => results[c.id]?.trim() || skipped[c.id]).length;
  const linked = !!cell.workItemId && !!state.projects.find((x) => x.id === cell.projectId)?.azureProject;
  const withFiles = async (fn: () => Promise<unknown>) => {
    if (files.length) await hive().addAttachments(cell.id, files.map((f) => ({ name: f.name, data: f.data })));
    await fn();
  };
  const names = () => (files.length ? ` (I attached: ${files.map((f) => f.name).join(', ')})` : '');
  const press = async (b: Btn) => {
    const t = text.trim();
    if (b.needText && !t && !files.length) return;
    if (await act(() => (b.files ? withFiles(() => b.run(t)) : b.run(t)), b.ok)) {
      setText('');
      setFiles([]);
      p.onSent();
    }
  };
  const chat: Btn = {
    label: 'Send',
    needText: true,
    files: true,
    run: (t) => hive().chat(cell.id, t || 'See the attached files.', files.map((f) => f.name)),
    ok: cell.status === 'running' || cell.status === 'queued' ? 'Sent. The bee reads it in its next turn.' : 'Sent. The bee answers here, then it waits for you again.'
  };
  const changesBtn = (primary = false) =>
    hasWork ? (
      <button className={`btn${primary ? ' primary' : ''}`} onClick={() => setShowChanges(true)}>
        Review changes
      </button>
    ) : null;

  let title: React.ReactNode = null;
  let sub: React.ReactNode = null;
  let btns: Btn[] = [];
  let extra: React.ReactNode = null;
  let below: React.ReactNode = null;
  let composer = true;
  let placeholder = 'Write to the bee: ask why, correct it, or give it a log or a file.';
  let sendWith = chat;

  const removed = isRemoved(cell);
  if (cell.later) {
    composer = false;
    title = <>🕒 Postponed {laterLabel(cell)}.</>;
    sub = cell.later.note ?? 'It comes back exactly where it was, with a notification.';
    extra = (
      <>
        <button className="btn primary" onClick={p.actions.bringBack}>
          Bring back now
        </button>
        <button className="btn" onClick={p.actions.later}>
          Change time…
        </button>
      </>
    );
  } else if (removed) {
    composer = false;
    title = 'Removed from the hive.';
    sub = 'Restore puts it back where it was, with its conversation and work.';
    extra = (
      <>
        <button className="btn primary" onClick={p.actions.restore}>
          Restore
        </button>
        <button className="btn danger" onClick={p.actions.del}>
          Delete for good…
        </button>
      </>
    );
  } else if (cell.status === 'running' || cell.status === 'queued') {
    title = cell.status === 'running' ? <>The bees are working{cell.withBees ? ' on your reply' : ''}.</> : plannedAhead(cell) ? 'Planned: it waits for the project folder.' : 'Waiting for a free bee.';
    sub = 'You can still write: your message goes in its next turn.';
    btns = [{ ...chat, primary: true }];
    extra = (
      <button className="btn" onClick={() => act(() => hive().stopTask(cell.id), 'Stopped. The task waits for you.')}>
        Stop
      </button>
    );
  } else if (cell.status === 'approval' && cell.approvalKind === 'quickfix') {
    title = <>Cause found, with the fix.</>;
    sub = 'Fix it: the Coder makes exactly this fix, builds, and runs the tests near it; then a quick review.';
    placeholder = 'A note for the Coder (optional), or a question for the bee (Send).';
    btns = [
      { label: 'Fix it', primary: true, run: (t) => hive().approve(cell.id, t), ok: 'The Coder makes the fix.' },
      { label: 'Investigate fully', run: () => hive().setDepth(cell.id, 'full'), ok: 'The Investigator looks into it fully.' },
      { label: 'Finish: no code change', run: (t) => hive().finishNoCode(cell.id, t), ok: 'Finished without a code change.' },
      chat
    ];
  } else if (cell.status === 'approval' && cell.approvalKind === 'rootcause') {
    title = <>The investigation is done: your decision.</>;
    sub = 'Fix it in code (the Planner proposes the smallest fix, then your usual approval), or finish here with this explanation, e.g. for a data, index, configuration or infrastructure issue.';
    placeholder = 'A note for the bees (optional), or what else to check.';
    btns = [
      { label: 'Propose a fix', primary: true, run: (t) => hive().approve(cell.id, t), ok: 'The Planner proposes the fix.' },
      { label: 'Finish: no code change', run: (t) => hive().finishNoCode(cell.id, t), ok: 'Finished without a code change.' },
      { label: 'Investigate further', needText: true, run: (t) => hive().requestChanges(cell.id, t), ok: `Sent back to the ${bee?.name} bee.` },
      { label: 'This is simple, just fix it', run: () => hive().setDepth(cell.id, 'quick'), ok: 'The Investigator gives the cause and the fix now.' },
      chat
    ];
    below = (
      <details className="bar-limits">
        <summary className="small">Limits for this task ({(cell.limits ?? []).length})</summary>
        <LimitsBox cell={cell} />
      </details>
    );
  } else if (cell.status === 'approval' && cell.approvalKind === 'push') {
    title = 'All bees are done.';
    sub = (
      <>
        Approving pushes branch <code>{cell.branch}</code> to Azure Repos and opens the pull request.
      </>
    );
    btns = [{ label: 'Push and open pull request', primary: true, run: () => hive().approve(cell.id), ok: 'Pushing and opening the pull request.' }, chat];
    extra = (
      <>
        {changesBtn()}
        <button className="btn" onClick={() => act(() => hive().openPath(cell.worktree))}>
          Open work folder
        </button>
      </>
    );
  } else if (cell.status === 'approval') {
    const what = latest?.updated ? ` (updated after your chat)` : latest?.restoredFrom ? ' (the earlier version you chose)' : '';
    const opt = p.hasOptions && chosen ? ` · ${chosen.replace(/:.*/, '')}${chosen !== recommended ? ' (not the recommended one)' : ''}` : '';
    const goes = nextBee ? `goes to the ${nextBee.step ?? nextBee.name} step` : 'then the work is ready for you';
    title = (
      <>
        Approving: {stepName}
        {what}
        {opt} · {goes}
        {stageMsgs.length ? ` with your ${stageMsgs.length} chat message${stageMsgs.length === 1 ? '' : 's'}` : ''}
      </>
    );
    placeholder = 'Talk it over first (Send), add a note to your approval, or say what to redo.';
    btns = [
      {
        label: chosen && p.hasOptions ? `Approve ${chosen.replace(/:.*/, '')} and continue` : 'Approve and continue',
        primary: true,
        files: true,
        run: (t) => hive().approve(cell.id, [chosen && p.hasOptions && chosen !== recommended ? `Build ${chosen}, not the recommended option.` : '', t].filter(Boolean).join(' '), (p.hasOptions && chosen) || undefined),
        ok: 'Approved. The next bee takes over.'
      },
      { label: `Ask to redo`, needText: true, files: true, run: (t) => hive().requestChanges(cell.id, t + names()), ok: `Sent back to the ${bee?.name} bee.` },
      chat
    ];
    if (talkedSince > 0)
      below = (
        <div className="bar-notice">
          <span className="grow small">
            You talked with the bee after its {answerWord(bee?.id ?? '', named)}. Approving sends your messages along; or have the bee write them into the {answerWord(bee?.id ?? '', named)} first.
          </span>
          <button
            className="btn small"
            onClick={() =>
              act(
                () => hive().chat(cell.id, `Please update the ${answerWord(bee?.id ?? '', named)} with what we agreed in this chat. Write the full updated version.`),
                'The bee updates it. It waits for you again after.'
              )
            }
          >
            Update the {answerWord(bee?.id ?? '', named)} with what we agreed
          </button>
        </div>
      );
    extra = (
      <>
        {changesBtn()}
        {latestText && /planner|lead-plan/.test(bee?.id ?? '') && <CopyPlanButton cell={cell} answer={latestText} chosen={chosen} />}
      </>
    );
  } else if (cell.status === 'question') {
    const any = (cell.pendingAccess ?? []).length > 0;
    title = checks.length ? (
      <>
        Run the checks above and paste what you get · {answered}/{checks.length} done
      </>
    ) : any ? (
      'The bee asks to read another project (above).'
    ) : (
      'The bee asks you (above).'
    );
    sub = 'Your answer goes to the bee and it carries on.';
    placeholder = checks.length ? 'Anything else for the bee: what you noticed, a limit (“don’t touch the users table”), or a question.' : 'Your answer for the bee. You can paste screenshots here too.';
    const composeAnswer = (t: string) => {
      const parts: string[] = [];
      for (const c of checks) {
        if (skipped[c.id]) parts.push(`Check ${c.id} (${c.title}): skipped, I can't run it.`);
        else if (results[c.id]?.trim()) parts.push(`Check ${c.id} (${c.title}) result:\n\`\`\`\n${results[c.id].trim()}\n\`\`\``);
      }
      if (t) parts.push(t);
      return parts.join('\n\n');
    };
    const ready = !!composeAnswer(text.trim()) || files.length > 0;
    const answer: Btn = {
      label: checks.length ? 'Send results' : 'Send answer and continue',
      primary: true,
      files: true,
      run: (t) => hive().answer(cell.id, (composeAnswer(t) || 'See the attached files.') + names(), files.map((f) => f.name)),
      ok: checks.length ? 'Sent. The bee looks at your results.' : 'Answer sent. The bee continues.'
    };
    sendWith = answer;
    btns = ready ? [answer] : [{ ...answer, needText: true }];
    if (checks.length)
      btns.push({
        label: 'Conclude with what you have',
        files: true,
        run: (t) => hive().answer(cell.id, [composeAnswer(t), 'No more checks: conclude with what you have, and list the assumptions clearly.'].filter(Boolean).join('\n\n'), files.map((f) => f.name)),
        ok: 'The bee concludes with what it has.'
      });
    below = (
      <details className="bar-limits">
        <summary className="small">Limits for this task ({(cell.limits ?? []).length})</summary>
        <LimitsBox cell={cell} />
      </details>
    );
  } else if (cell.status === 'escalated') {
    const byYou = cell.note === 'You stopped the bee.';
    title = byYou ? 'You stopped the bee.' : null;
    sub = byYou ? 'It keeps its conversation: continue (with a hint if you like), or take it from here.' : null;
    placeholder = 'Give the bee a hint (optional).';
    btns = [
      {
        label: text.trim() ? (byYou ? 'Continue with my hint' : 'Retry with my hint') : byYou ? 'Continue' : 'Retry this step',
        primary: true,
        files: true,
        run: (t) => hive().retry(cell.id, t + names()),
        ok: byYou ? 'Carrying on.' : 'Trying again.'
      },
      { label: 'I will take it from here', run: () => hive().takeOver(cell.id), ok: direct ? 'It is yours now. The changes so far are in your folder.' : 'It is yours now. The work so far stays on its branch.' },
      chat
    ];
    extra = changesBtn();
  } else if (cell.status === 'honey') {
    title = cell.note ?? 'Ready for your review.';
    placeholder = direct ? 'What should change? The Coder picks it up and changes the files again.' : 'What should change? The Coder picks it up and updates the same pull request.';
    btns = [
      { label: 'Request changes', needText: true, files: true, run: (t) => hive().requestChanges(cell.id, t + names()), ok: 'Sent back to the bees.' },
      chat,
      { label: direct ? 'Mark done (I checked it in)' : 'Mark merged', run: () => hive().markMerged(cell.id), ok: direct ? 'Marked as done.' : 'Marked as merged.' }
    ];
    sendWith = btns[0];
    extra = (
      <>
        {changesBtn(!cell.prUrl)}
        {cell.prUrl && (
          <button className="btn primary" onClick={() => act(() => hive().openExternal(cell.prUrl!))}>
            Open pull request
          </button>
        )}
        {direct && (
          <button className="btn" onClick={() => act(() => hive().openPath(cell.worktree))}>
            Open project folder
          </button>
        )}
        <ShelveButton cell={cell} />
      </>
    );
    below = (
      <div className="col" style={{ gap: 8 }}>
        <CheckinComment cell={cell} />
        <GiveTo cell={cell} onDone={p.onSelect} />
      </div>
    );
  } else {
    // Finished.
    composer = false;
    title = cell.status === 'merged' ? (direct ? 'Done.' : 'Merged.') : cell.status === 'handed' ? 'You took it over.' : 'Cancelled.';
    sub = cell.finishedAt ? `Finished ${when(cell.finishedAt)}.` : null;
    below = <GiveTo cell={cell} onDone={p.onSelect} />;
  }

  return (
    <footer className={`tv-bar${composer ? '' : ' slim'}`} aria-label="Your decision">
      {(title || sub || p.next) && (
        <div className="bar-head">
          <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
            {title && <b className="bar-title">{title}</b>}
            {sub && <span className="small muted">{sub}</span>}
          </div>
          {p.next && (
            <button className="linkbtn small next-btn" onClick={p.onNext} title="The next task waiting for you (Ctrl+.)" data-whatsnew="next-waiting">
              Next waiting →
            </button>
          )}
        </div>
      )}
      {cell.status === 'escalated' && <StopLine cell={cell} />}
      {below}
      {composer && (
        <AttachArea files={files} onChange={setFiles} compact>
          <textarea
            className="input"
            rows={2}
            title={`Ctrl+Enter: ${sendWith.label}${(cell.thread ?? []).some((m) => editable(m, cell)) ? ' · ↑ in an empty box edits your last message' : ''}`}
            placeholder={placeholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="Your message"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void press(sendWith);
              }
              if (e.key === 'ArrowUp' && !text && !files.length && p.onEditLast()) e.preventDefault();
            }}
          />
        </AttachArea>
      )}
      <div className="row bar-btns">
        {btns.map((b) => (
          <button key={b.label} className={`btn${b.primary ? ' primary' : ''}`} disabled={b.needText && !text.trim() && !files.length} onClick={() => void press(b)}>
            {b.label}
          </button>
        ))}
        {extra}
        {linked && ACTIVE.includes(cell.status) && !cell.later && <CommentButton cell={cell} text={commentText(cell, latestText, bee?.name)} />}
        {direct && cell.baseRef && ACTIVE.includes(cell.status) && cell.status !== 'running' && !cell.later && <GetLatestButton projectId={cell.projectId} className="btn" />}
        {composer && <span className="small muted bar-hint">Ctrl+Enter: {sendWith.label}</span>}
      </div>
      {showChanges && <ChangesModal cell={cell} onClose={() => setShowChanges(false)} />}
    </footer>
  );
}

function commentText(cell: Cell, output: string, beeName?: string): string {
  if (cell.status === 'question') return `Question from AutoHive (${beeName} bee):\n\n${cell.question ?? ''}`;
  if (cell.status === 'escalated') return `AutoHive note: ${cell.note ?? ''}`;
  if (cell.status === 'approval' && cell.approvalKind !== 'push') return `Plan from AutoHive (${beeName} bee):\n\n${output.replace(/```autohive-(options|mockup)[\s\S]*?```/g, '').trim().slice(0, 3500)}`;
  if (cell.prUrl) return `Pull request: ${cell.prUrl}`;
  return `AutoHive: ${cell.note ?? ''}`;
}

/** Shows the comment first, lets you edit it, and posts it only when you press Send. */
function CommentButton({ cell, text }: { cell: Cell; text: string }) {
  const { act } = useHive();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(text);
  const sent = cell.comments ?? [];
  return (
    <>
      <button
        className="btn"
        onClick={() => {
          setDraft(text);
          setOpen(true);
        }}
        title={sent.length ? `Comments sent: ${sent.length}, last at ${hhmm(sent[sent.length - 1].at)}` : undefined}
      >
        Send as comment{sent.length ? ` (${sent.length} sent)` : ''}
      </button>
      {open && (
        <Modal title={`Comment on work item #${cell.workItemId}`} onClose={() => setOpen(false)}>
          <p className="muted small">Everyone who opens the work item in TFS can see this comment, posted under your name. Edit it as you like before sending.</p>
          <textarea className="input" rows={10} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="row">
            <button className="btn primary" disabled={!draft.trim()} onClick={async () => (await act(() => hive().postComment(cell.id, draft), 'Comment posted on the work item.')) && setOpen(false)}>
              Send comment
            </button>
            <button className="btn" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
