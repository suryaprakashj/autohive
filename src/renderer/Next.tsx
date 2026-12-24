import { useEffect, useMemo, useState } from 'react';
import type { Bee, Cell, Rule } from '../shared/types';
import { beeLabel, lineFor } from '../shared/types';
import { estimate, estimateText, hive, lineKey, money, useHive } from './api';
import { Markdown, Modal } from './components';
import { parseOptions, withoutBlocks } from '../main/bees';
import { marked } from 'marked';

const FINISHED = ['merged', 'handed', 'cancelled'];

/** The bee that usually comes next after the last one in a task's line. */
function usualNext(cell: Cell, bees: Bee[]): string {
  const line = lineFor(cell, bees);
  const last = line.at(-1);
  const id = last?.from ?? last?.id ?? '';
  const next: Record<string, string> = { triage: 'planner', investigator: 'coder', planner: 'coder', coder: 'tester', tester: 'reviewer', reviewer: 'reporter' };
  const want = next[id] ?? 'coder';
  return bees.find((b) => b.id === want && b.enabled)?.id ?? bees.find((b) => b.enabled && b.id !== 'lead')?.id ?? '';
}

/**
 * Continue with another bee: shown when a task's work is ready (honey) and on finished tasks. The
 * usual next bee is picked already; a note goes with it ("use option 2").
 */
export function GiveTo({ cell, onDone }: { cell: Cell; onDone?: (id: string) => void }) {
  const { state, act, toast } = useHive();
  const bees = [...state.bees].filter((b) => b.enabled && b.id !== 'lead').sort((a, b) => a.order - b.order);
  const [bee, setBee] = useState(() => usualNext(cell, state.bees));
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => setBee(usualNext(cell, state.bees)), [cell.id, cell.updatedAt]);
  const finished = FINISHED.includes(cell.status);
  if (!['honey', ...FINISHED].includes(cell.status) || !bees.length) return null;
  const est = estimate(state.cells, state.runs, cell.projectId, lineKey({ beeIds: [bee], beeMode: cell.beeMode }));
  const name = bees.find((b) => b.id === bee)?.name ?? 'bee';
  const go = async () => {
    let id = '';
    if (await act(async () => void (id = await hive().giveTo(cell.id, bee, note)), finished ? `A follow-up task for the ${name} bee was added.` : `Given to the ${name} bee.`)) {
      setNote('');
      setOpen(false);
      if (finished) {
        toast('It keeps the conversation and the earlier answers.');
        onDone?.(id);
      }
    }
  };
  if (!open)
    return (
      <div className="give-to row">
        <span className="small grow">
          <b>Continue with another bee?</b> <span className="muted">{finished ? 'A follow-up task, with this conversation and its answers.' : 'Same task, same folder and conversation.'}</span>
        </span>
        <button className="btn small" onClick={() => setOpen(true)} data-whatsnew="give-to">
          Continue with…
        </button>
      </div>
    );
  return (
    <div className="give-to col" role="group" aria-label="Continue with another bee">
      <div className="give-row">
        <label className="small muted" htmlFor={`give-${cell.id}`}>
          Continue with
        </label>
        <select id={`give-${cell.id}`} value={bee} onChange={(e) => setBee(e.target.value)}>
          {bees.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <input className="input grow" placeholder='Note for the bee (optional), e.g. "use option 2"' value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && bee && void go()} />
      </div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small muted">{est ? `${name} alone: ${estimateText(est)} (from ${est.n} of your tasks).` : finished ? 'The code may have changed since; the bee looks at it as it is now.' : 'The bee starts from what is already done.'}</span>
        <span className="row" style={{ gap: 6 }}>
          <button className="btn small" onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button className="btn small primary" disabled={!bee} onClick={go}>
            Give to it
          </button>
        </span>
      </div>
    </div>
  );
}

/** Redo a step with a note: what goes, what is put back, then it runs again. */
export function RedoStep({ cell, beeId, label }: { cell: Cell; beeId: string; label: string }) {
  const { act } = useHive();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [impact, setImpact] = useState<{ steps: string[]; files: number; ok: boolean; why?: string } | null>(null);
  useEffect(() => {
    if (open) void hive().redoImpact(cell.id, beeId).then(setImpact).catch(() => setImpact(null));
  }, [open, cell.id, beeId, cell.updatedAt]);
  if (FINISHED.includes(cell.status)) return null;
  if (!open)
    return (
      <button className="linkbtn small" onClick={() => setOpen(true)} data-whatsnew="redo">
        Redo this step…
      </button>
    );
  const later = impact?.steps.filter((s) => s !== label.replace(/ step$/, '')) ?? [];
  return (
    <div className="redo-box col" role="group" aria-label={`Redo the ${label}`}>
      <b className="small">Redo the {label}</b>
      <textarea className="input" rows={2} autoFocus placeholder="What should it do differently? e.g. Don't touch the stored procedure, fix it in the service." value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)} />
      {impact && !impact.ok && <span className="small bad">{impact.why}</span>}
      {impact?.ok && (
        <span className="small muted">
          {[
            `Its answer is set aside (you can still read it)`,
            later.length ? `the later steps too (${later.join(', ')})` : '',
            impact.files ? `${impact.files} file change${impact.files === 1 ? '' : 's'} the bees made since are undone` : ''
          ]
            .filter(Boolean)
            .join('; ')}
          . Earlier steps are kept.
        </span>
      )}
      <div className="row" style={{ gap: 6 }}>
        <button className="btn small primary" disabled={!impact?.ok} onClick={async () => (await act(() => hive().redoStep(cell.id, beeId, note), `The ${label} runs again.`)) && setOpen(false)}>
          {cell.status === 'running' ? 'Stop and redo' : 'Redo it'}
        </button>
        <button className="btn small" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** After a redo with a note: keep the note as a rule, so the bees learn from the correction. */
export function RuleOffer({ cell }: { cell: Cell }) {
  const { state, act } = useHive();
  const offer = cell.ruleOffer;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [where, setWhere] = useState<'project' | 'all'>('project');
  const [who, setWho] = useState<'bee' | 'all'>('bee');
  const project = state.projects.find((p) => p.id === cell.projectId);
  useEffect(() => {
    if (!offer) return;
    setText(offer.text);
    setBusy(true);
    void hive()
      .improveRule(offer.text)
      .then((r) => r.ok && setText(r.text))
      .catch(() => undefined)
      .finally(() => setBusy(false));
  }, [offer?.text]);
  if (!offer) return null;
  const save = () => {
    const rule: Rule = { id: `r${Date.now().toString(36)}`, text: text.trim(), scope: where === 'project' ? 'projects' : 'all', projectIds: where === 'project' ? [cell.projectId] : [], beeIds: who === 'bee' ? [offer.beeId] : [], enabled: true };
    return act(async () => {
      await hive().saveConfig({ rules: [...(state.config.rules ?? []), rule] });
      await hive().dismissRuleOffer(cell.id);
    }, 'Saved as a rule. See it on the Rules page.');
  };
  return (
    <div className="rule-offer col" role="group" aria-label="Make this a rule">
      <b>Make this a rule for the {offer.beeName} bee?</b>
      <span className="small muted">Your note, reworded as a rule. The bees then follow it in every task, not only this one.</span>
      <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-label="Rule text" />
      {busy && <span className="small muted">Rewording…</span>}
      <div className="grid2" style={{ gap: 8 }}>
        <div className="seg2" role="radiogroup" aria-label="Which projects">
          <button role="radio" aria-checked={where === 'project'} className={where === 'project' ? 'on' : ''} onClick={() => setWhere('project')}>
            {project ? `Only ${project.name}` : 'This project'}
          </button>
          <button role="radio" aria-checked={where === 'all'} className={where === 'all' ? 'on' : ''} onClick={() => setWhere('all')}>
            All projects
          </button>
        </div>
        <div className="seg2" role="radiogroup" aria-label="Which bees">
          <button role="radio" aria-checked={who === 'bee'} className={who === 'bee' ? 'on' : ''} onClick={() => setWho('bee')}>
            {offer.beeName} bee
          </button>
          <button role="radio" aria-checked={who === 'all'} className={who === 'all' ? 'on' : ''} onClick={() => setWho('all')}>
            All bees
          </button>
        </div>
      </div>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn small primary" disabled={busy || text.trim().length < 5} onClick={save}>
          Save as a rule
        </button>
        <button className="btn small" onClick={() => act(() => hive().dismissRuleOffer(cell.id))}>
          Not now
        </button>
      </div>
    </div>
  );
}

/** Ask about this task: the bee that did the work answers from its own conversation, read-only. */
export function AskPanel({ cell }: { cell: Cell }) {
  const { act } = useHive();
  const [q, setQ] = useState('');
  const asks = (cell.asks ?? []).filter((a) => !a.about);
  const asking = (cell.asks ?? []).some((a) => a.status === 'asking');
  const running = cell.status === 'running';
  const send = async () => (await act(() => hive().askAbout(cell.id, q))) && setQ('');
  return (
    <div className="ask col" aria-label="Ask about this task" data-whatsnew="ask">
      <div className="chat-head">
        <b>Ask about this task</b>
        <span className="small muted">The bee that did it answers from its own conversation. It only reads: nothing changes.</span>
      </div>
      {asks.map((a) => (
        <div key={a.id} className="col" style={{ gap: 6 }}>
          <div className="bubble you">
            <div className="small muted">You · {new Date(a.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{a.q}</div>
          </div>
          <div className={`bubble bee${a.status === 'failed' ? ' failed' : ''}`}>
            <div className="small muted">
              {a.bee}
              {a.fromSaved ? ' · answered from the saved answers (its conversation was no longer there)' : ''}
              {a.costUsd ? ` · ${money(a.costUsd)}` : ''}
            </div>
            {a.status === 'asking' ? <span className="small muted">Thinking…</span> : <Markdown text={a.a ?? ''} />}
          </div>
        </div>
      ))}
      <textarea
        className="input"
        rows={2}
        placeholder={'e.g. "Why did you change the timeout here?"'}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && q.trim()) {
            e.preventDefault();
            void send();
          }
        }}
        disabled={running}
      />
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small muted">{running ? 'A bee is working on this task: ask when it stops.' : 'Ctrl+Enter sends.'}</span>
        <button className="btn primary small" disabled={!q.trim() || asking || running} onClick={send}>
          Ask
        </button>
      </div>
    </div>
  );
}

/** Copy text (and a formatted version) to the clipboard. */
export async function copyRich(text: string, html?: string): Promise<void> {
  await hive().copyRich(html ?? `<pre>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`, text);
}

/** A check-in comment for the changes, to paste into Visual Studio. Made on this PC, no Claude. */
export function CheckinComment({ cell }: { cell: Cell }) {
  const { toast } = useHive();
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open && text === null) void hive().checkinComment(cell.id).then(setText).catch(() => setText(''));
  }, [open]);
  if (cell.status !== 'honey' || cell.workMode !== 'direct' || !cell.baseRef) return null;
  return (
    <details className="checkin" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} data-whatsnew="checkin">
      <summary>
        <b>Check-in comment</b> <span className="small muted">for Visual Studio's check-in window</span>
      </summary>
      {text === null ? (
        <p className="small muted">Writing it…</p>
      ) : (
        <>
          <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="Check-in comment" />
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="small muted">Edit it if you like. AutoHive never checks in.</span>
            <button
              className="btn small primary"
              disabled={!text.trim()}
              onClick={async () => {
                await copyRich(text);
                toast('Copied. Paste it into the check-in window.');
              }}
            >
              Copy
            </button>
          </div>
        </>
      )}
    </details>
  );
}

/** The plan as text and HTML for a work item's Discussion (you paste it; AutoHive never comments). */
export function planForWorkItem(cell: Cell, answer: string, chosen?: string | null): { text: string; html: string } {
  const options = parseOptions(answer);
  const parts = [`## Plan${cell.workItemId ? ` for #${cell.workItemId}` : ''}: ${cell.title}`, '', withoutBlocks(answer)];
  if (options.length) {
    parts.push('', '### Options considered');
    for (const o of options) {
      const tag = chosen && chosen.startsWith(o.name) ? ' (chosen)' : o.recommended ? ' (recommended)' : '';
      parts.push(`- **${o.name}${tag}**: ${o.summary}${o.effort ? ` Effort: ${o.effort}.` : ''}${o.risk ? ` Risk: ${o.risk}.` : ''}`);
    }
  }
  const md = parts.join('\n').replace(/\n{3,}/g, '\n\n');
  const html = marked.parse(md, { async: false }) as string;
  const text = md.replace(/^#{1,6}\s+/gm, '').replace(/\*\*(.*?)\*\*/g, '$1').replace(/`([^`]*)`/g, '$1');
  return { text, html };
}

export function CopyPlanButton({ cell, answer, chosen }: { cell: Cell; answer: string; chosen?: string | null }) {
  const { toast } = useHive();
  return (
    <button
      className="btn small"
      data-whatsnew="copy-plan"
      title="Copies the plan, formatted, to paste into the work item's Discussion"
      onClick={async () => {
        const p = planForWorkItem(cell, answer, chosen);
        await copyRich(p.text, p.html);
        toast('Plan copied. Paste it into the work item’s Discussion.');
      }}
    >
      Copy for work item
    </button>
  );
}

/** A stand-up note from your tasks, to edit and copy. Nothing is sent anywhere. */
export function StandupModal({ onClose }: { onClose: () => void }) {
  const { toast } = useHive();
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    void hive()
      .standup()
      .then(setText)
      .catch((e) => toast((e as Error).message, true));
  }, []);
  return (
    <Modal title="My stand-up" onClose={onClose}>
      <p className="small muted">From your tasks in AutoHive. Edit it, then copy it to wherever your team posts updates. Nothing is sent anywhere.</p>
      {text === null ? (
        <p className="muted">Writing it…</p>
      ) : (
        <textarea className="input mono-ish" rows={Math.min(18, Math.max(8, text.split('\n').length + 1))} value={text} onChange={(e) => setText(e.target.value)} aria-label="Stand-up note" />
      )}
      <div className="row">
        <button
          className="btn primary"
          disabled={!text}
          onClick={async () => {
            await copyRich(text!);
            toast('Copied.');
            onClose();
          }}
        >
          Copy
        </button>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/** Which bees a task will have, chosen in New cell or From Boards: all of them, or a pick. */
export function useBeeChoice(projectDefault?: string[]) {
  const { state } = useHive();
  const enabled = useMemo(() => [...state.bees].filter((b) => b.enabled && b.id !== 'lead').sort((a, b) => a.order - b.order), [state.bees]);
  const [who, setWho] = useState<'all' | 'choose'>(projectDefault?.length ? 'choose' : 'all');
  const [chosen, setChosen] = useState<string[]>(projectDefault?.length ? projectDefault : ['planner']);
  const reset = (d?: string[]) => {
    setWho(d?.length ? 'choose' : 'all');
    setChosen(d?.length ? d : ['planner']);
  };
  const ids = who === 'choose' ? enabled.filter((b) => chosen.includes(b.id)).map((b) => b.id) : undefined;
  return { enabled, who, setWho, chosen, setChosen, ids, reset };
}

/** One plain line: what the chosen bees will do. */
export function choiceLine(ids: string[], bees: Bee[], mode: 'lead' | 'separate', planWaits: boolean): string {
  const by = (id: string) => bees.find((b) => b.id === id);
  const names = ids.map((id) => by(id)?.name ?? id);
  if (!ids.length) return 'Tick at least one bee.';
  const parts: string[] = [];
  const has = (id: string) => ids.includes(id);
  if (has('triage')) parts.push(`the ${by('triage')?.name ?? 'Triage'} bee reads the task`);
  if (has('investigator')) parts.push(`the ${by('investigator')?.name ?? 'Investigator'} finds the cause${has('coder') ? ' and waits for your decision' : ''}`);
  if (has('planner')) parts.push(`the ${by('planner')?.name ?? 'Planner'} plans${has('coder') && planWaits ? ', waits for your OK' : ''}`);
  if (has('coder')) parts.push(`the ${by('coder')?.name ?? 'Coder'} changes the files`);
  if (has('tester')) parts.push(`the ${by('tester')?.name ?? 'Tester'} ${has('coder') ? 'tests them' : 'builds and runs the tests'}`);
  if (has('reviewer')) parts.push(`the ${by('reviewer')?.name ?? 'Reviewer'} reviews ${has('coder') ? 'the change' : 'your pending changes'}`);
  if (has('reporter')) parts.push(`the ${by('reporter')?.name ?? 'Reporter'} writes the summary`);
  for (const id of ids.filter((x) => !['triage', 'investigator', 'planner', 'coder', 'tester', 'reviewer', 'reporter'].includes(x))) parts.push(`the ${by(id)?.name ?? id} bee does its job`);
  let s = parts.join(', then ');
  s = s.charAt(0).toUpperCase() + s.slice(1) + '.';
  const edits = ids.some((id) => by(id)?.tools.includes('edit'));
  if (!edits) s += ' Nothing in your code changes: you get the answer.';
  else if (!has('tester') && !has('reviewer')) s += ' Nothing is tested.';
  if (ids.length > 1 && mode === 'lead' && ids.filter((id) => ['triage', 'investigator', 'planner', 'coder', 'tester'].includes(id)).length > 1) s += ' They work as one conversation, like the Lead bee.';
  return names.length ? s : '';
}

/** Tick boxes for Choose bees, with quick picks and the one line saying what will happen. */
export function BeeChooser({ c, projectId }: { c: ReturnType<typeof useBeeChoice>; projectId: string }) {
  const { state } = useHive();
  const presets: { key: string; label: string; ids: string[] }[] = [
    { key: 'plan', label: 'Plan only', ids: ['planner'] },
    { key: 'plan-code', label: 'Plan then code', ids: ['planner', 'coder'] },
    { key: 'code-test', label: 'Code then test', ids: ['coder', 'tester'] },
    { key: 'code-test-review', label: 'Code, test and review', ids: ['coder', 'tester', 'reviewer'] }
  ].filter((p) => p.ids.every((id) => c.enabled.some((b) => b.id === id)));
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const est = c.ids?.length ? estimate(state.cells, state.runs, projectId, lineKey({ beeIds: c.ids })) : null;
  const estAll = c.who === 'all' ? estimate(state.cells, state.runs, projectId, lineKey({ beeMode: state.config.beeMode })) : null;
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="seg2" role="radiogroup" aria-label="Who does this task?" data-whatsnew="choose-bees">
        <button role="radio" aria-checked={c.who === 'all'} className={c.who === 'all' ? 'on' : ''} onClick={() => c.setWho('all')}>
          All the bees
        </button>
        <button role="radio" aria-checked={c.who === 'choose'} className={c.who === 'choose' ? 'on' : ''} onClick={() => c.setWho('choose')}>
          Choose bees
        </button>
      </div>
      {c.who === 'choose' && (
        <>
          <div className="presets" role="group" aria-label="Quick picks">
            {presets.map((p) => (
              <button key={p.key} className={`chip pick${same(p.ids, c.chosen) ? ' on' : ''}`} aria-pressed={same(p.ids, c.chosen)} onClick={() => c.setChosen(p.ids)}>
                {p.label}
              </button>
            ))}
          </div>
          <div className="bee-ticks" role="group" aria-label="Bees">
            {c.enabled.map((b) => (
              <label key={b.id} className={`check bee-tick${c.chosen.includes(b.id) ? ' on' : ''}`}>
                <input type="checkbox" checked={c.chosen.includes(b.id)} onChange={() => c.setChosen(c.chosen.includes(b.id) ? c.chosen.filter((x) => x !== b.id) : [...c.chosen, b.id])} />
                {b.name}
              </label>
            ))}
          </div>
          <p className="small choice-line">{choiceLine(c.ids ?? [], state.bees, state.config.beeMode ?? 'lead', state.config.mode === 'manual' || (state.config.mode === 'semi' && state.config.gates.plan))}</p>
        </>
      )}
      {(est || estAll) && <p className="small muted estimate">Rough guide from your past tasks: {estimateText((est ?? estAll)!)}.</p>}
    </div>
  );
}

export { beeLabel };
