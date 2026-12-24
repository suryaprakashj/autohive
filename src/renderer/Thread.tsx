import { useState } from 'react';
import type { Cell, Rule, ThreadMessage } from '../shared/types';
import { parseChecks } from '../main/bees';
import { hive, useHive } from './api';
import { AttachArea, Modal, type PendingFile } from './components';
import { useWording, WordingCompare } from './Wording';
import { BeeOutput, CheckCard } from './BeeOutput';

const when = (at: string) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The limits you gave for this task: always followed by the bees, editable, and can be saved as a rule. */
export function LimitsBox({ cell }: { cell: Cell }) {
  const { state, act } = useHive();
  const [adding, setAdding] = useState('');
  const limits = cell.limits ?? [];
  const save = (next: string[]) => act(() => hive().setLimits(cell.id, next));
  const w = useWording();
  const keepRule = (text: string) => {
    const rule: Rule = { id: `r${Date.now().toString(36)}`, text, scope: 'projects', projectIds: [cell.projectId], beeIds: [], enabled: true };
    w.clear();
    return act(() => hive().saveConfig({ rules: [...(state.config.rules ?? []), rule] }), 'Saved as a rule for this project. Edit it on the Rules page.');
  };
  /** Claude suggests a clear wording first; you choose which to keep. */
  const asRule = async (text: string) => {
    if (!(await w.ask(text))) await keepRule(text);
  };
  const ruleTexts = new Set((state.config.rules ?? []).map((r) => r.text));
  return (
    <div className="limits">
      {w.offer && (
        <Modal title="Save as a rule: check the wording" onClose={w.clear} wide>
          <p className="small muted">The rule applies to every task of this project. Choose which wording to save.</p>
          <WordingCompare typed={w.offer.typed} suggested={w.offer.suggested} note={w.offer.note} onSuggested={(t) => w.setOffer({ ...w.offer!, suggested: t })} onSave={(t) => void keepRule(t)} onBack={w.clear} />
        </Modal>
      )}
      <div className="small">
        <b>Limits for this task</b> <span className="muted">· the bees always follow these, for this task only</span>
      </div>
      {limits.length === 0 && <div className="small muted">None yet. When you say something like “don’t lock the users table”, it shows up here.</div>}
      {limits.map((l, i) => (
        <div key={i} className="limit">
          <span className="grow">{l}</span>
          {!ruleTexts.has(l) && (
            <button className="linkbtn small" disabled={w.busy} onClick={() => void asRule(l)}>
              {w.busy ? 'Checking…' : 'Save as rule'}
            </button>
          )}
          <button className="iconbtn" aria-label={`Remove the limit: ${l}`} onClick={() => save(limits.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input className="input grow" placeholder="Add a limit, e.g. We have no access to UAT" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button
          className="btn small"
          disabled={!adding.trim()}
          onClick={async () => {
            if (await save([...limits, adding.trim()])) setAdding('');
          }}
        >
          Add
        </button>
      </div>
    </div>
  );
}

export function Bubble({ m, latest }: { m: ThreadMessage; latest: boolean }) {
  if (m.from === 'you')
    return (
      <div className="bubble you">
        <div className="small muted">You · {when(m.at)}</div>
        <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>
        {m.files?.length ? <div className="small muted">Attached: {m.files.join(', ')}</div> : null}
      </div>
    );
  return (
    <div className="bubble bee">
      <div className="small muted">
        {/ bee\b/.test(m.bee ?? '') ? m.bee : `${m.bee ?? 'Bee'} bee`} · {when(m.at)}
      </div>
      <BeeOutput text={m.text} hideChecks={latest} />
    </div>
  );
}

/**
 * The conversation for a task waiting on you: the bee's rounds and your replies. The latest
 * round's checks become cards with a box for each result; you send them all back in one go.
 */
export function Thread({ cell, extraButtons }: { cell: Cell; extraButtons?: React.ReactNode }) {
  const { act } = useHive();
  const thread: ThreadMessage[] = cell.thread?.length ? cell.thread : cell.question ? [{ id: 'q', at: cell.updatedAt, from: 'bee', text: cell.question }] : [];
  const last = thread.at(-1);
  const checks = last?.from === 'bee' ? parseChecks(last.text) : [];
  const [results, setResults] = useState<Record<string, string>>({});
  const [skipped, setSkipped] = useState<Record<string, boolean>>({});
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const answered = checks.filter((c) => results[c.id]?.trim() || skipped[c.id]).length;
  const compose = () => {
    const parts: string[] = [];
    for (const c of checks) {
      if (skipped[c.id]) parts.push(`Check ${c.id} (${c.title}): skipped, I can't run it.`);
      else if (results[c.id]?.trim()) parts.push(`Check ${c.id} (${c.title}) result:\n\`\`\`\n${results[c.id].trim()}\n\`\`\``);
    }
    if (text.trim()) parts.push(text.trim());
    return parts.join('\n\n');
  };
  const send = async (body: string, ok: string) => {
    const names = files.map((f) => f.name);
    const done = await act(async () => {
      if (files.length) await hive().addAttachments(cell.id, files.map((f) => ({ name: f.name, data: f.data })));
      await hive().answer(cell.id, body + (names.length ? `\n(I attached: ${names.join(', ')})` : ''), names);
    }, ok);
    if (done) {
      setResults({});
      setSkipped({});
      setText('');
      setFiles([]);
    }
  };
  return (
    <div className="col" style={{ gap: 14 }}>
      <LimitsBox cell={cell} />
      <div className="thread" aria-label="Conversation with the bees">
        {thread.map((m, i) => (
          <Bubble key={m.id} m={m} latest={i === thread.length - 1 && checks.length > 0} />
        ))}
      </div>
      {checks.length > 0 && (
        <div className="col" style={{ gap: 8 }}>
          <p className="small">
            <b>Run these checks and paste what you get.</b> Skip any you can’t run. {answered}/{checks.length} done.
          </p>
          {checks.map((c) => (
            <CheckCard key={c.id} c={c} result={results[c.id]} onResult={(t) => setResults({ ...results, [c.id]: t })} skipped={!!skipped[c.id]} onSkip={(v) => setSkipped({ ...skipped, [c.id]: v })} />
          ))}
        </div>
      )}
      <AttachArea files={files} onChange={setFiles}>
        <textarea
          className="input"
          rows={3}
          placeholder={checks.length ? 'Anything else for the bee: what you noticed, a limit (“don’t touch the users table”), or a question like “what are you trying to find?”' : 'Your answer for the bee. You can paste screenshots here too.'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </AttachArea>
      <div className="row">
        <button className="btn primary" disabled={!compose().trim() && !files.length} onClick={() => send(compose() || 'See the attached files.', checks.length ? 'Sent. The bee looks at your results.' : 'Answer sent. The bee continues.')}>
          {checks.length ? 'Send results' : 'Send answer and continue'}
        </button>
        {checks.length > 0 && (
          <button className="btn" onClick={() => send([compose(), 'No more checks: conclude with what you have, and list the assumptions clearly.'].filter(Boolean).join('\n\n'), 'The bee concludes with what it has.')}>
            Conclude with what you have
          </button>
        )}
        {extraButtons}
      </div>
    </div>
  );
}
