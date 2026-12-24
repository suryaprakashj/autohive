import { useEffect, useState } from 'react';
import type { Bee, BeeOutcome, Model, ToolKey } from '../../shared/types';
import { LEAD_STEPS, lineFor, STEP_BEES, TOOL_LABELS } from '../../shared/types';
import { hive, useHive } from '../api';
import { Field } from '../components';

const MODELS: [Model, string][] = [
  ['opus', 'Opus: deepest thinking, slower'],
  ['sonnet', 'Sonnet: balanced'],
  ['haiku', 'Haiku: quick and cheap']
];

const OUTCOMES: [BeeOutcome, string][] = [
  ['question', 'May ask you a question'],
  ['too_large', 'May say a task is too large'],
  ['changes', 'May send work back to the Coder (reviewer)']
];

export function BeesPage() {
  const { state, act } = useHive();
  const bees = state.bees;
  const [sel, setSel] = useState(bees.find((b) => b.id === 'planner')?.id ?? bees[0]?.id);
  const cur = bees.find((b) => b.id === sel);
  const mode = state.config.mode;
  const how = state.config.beeMode ?? 'lead';
  const gated = (b: Bee) => mode === 'manual' || (mode === 'semi' && b.gate && state.config.gates.plan);
  // The order of work for a bug (it has every step), in the chosen way of working.
  const flow = lineFor({ isBug: true, beeMode: how }, bees);
  const stepOf = (id: string) => LEAD_STEPS.find((s) => s.from === id)?.step;
  // The step bees by their current names (you may have renamed them).
  const names = STEP_BEES.map((id) => bees.find((b) => b.id === id)?.name).filter(Boolean) as string[];
  const stepNames = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join('');

  const move = async (b: Bee, dir: -1 | 1) => {
    const i = bees.indexOf(b);
    const other = bees[i + dir];
    if (!other) return;
    await act(async () => {
      await hive().saveBee({ ...b, order: other.order });
      await hive().saveBee({ ...other, order: b.order });
    });
  };

  const addBee = () => {
    const id = `bee${Date.now().toString(36)}`;
    const order = Math.max(0, ...bees.map((b) => b.order)) + 1;
    void act(() =>
      hive().saveBee({
        id, name: 'New', order, model: 'sonnet', tools: ['read', 'search'], maxRetries: 1, timeoutMin: 20, gate: false, enabled: false, outcomes: ['question'],
        role: 'Describe this bee’s one job.', instructions: 'Write what this bee should do, step by step.'
      })
    ).then(() => setSel(id));
  };

  return (
    <>
      <div className="head">
        <div>
          <h1>Bees</h1>
          <p>
            {how === 'lead'
              ? 'The Lead bee does the task in one conversation, step by step; the Reviewer checks it with fresh eyes. It stops where you asked to approve.'
              : 'Each bee does one job. A cell visits the switched-on bees in this order and stops where you asked to approve.'}
          </p>
        </div>
        <button className="btn primary" onClick={addBee}>
          + New bee
        </button>
      </div>
      <section className="card col how-bees" aria-label="How the bees work">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <b>How the bees work</b>
          <div className="seg2" role="radiogroup" aria-label="How the bees work">
            <button role="radio" aria-checked={how === 'lead'} className={how === 'lead' ? 'on' : ''} onClick={() => act(() => hive().saveConfig({ beeMode: 'lead' }), 'New tasks use the Lead bee.')}>
              Lead bee
            </button>
            <button role="radio" aria-checked={how === 'separate'} className={how === 'separate' ? 'on' : ''} onClick={() => act(() => hive().saveConfig({ beeMode: 'separate' }), 'New tasks use separate bees.')}>
              Separate bees
            </button>
          </div>
        </div>
        <span className="small muted">
          {how === 'lead'
            ? `Faster: one Claude conversation reads the code once and remembers everything, from understanding the task to building and testing. Its steps use the instructions of ${stepNames} below.`
            : 'As before 0.8: each bee starts its own conversation and hands over to the next through written notes.'}{' '}
          Tasks already started keep the way they started with.
        </span>
      </section>
      <div className="flow" aria-label="Order of work">
        {flow
          .filter((b) => !b.pickOnly)
          .map((b, i, arr) => (
            <span key={b.id} className="row" style={{ gap: 6 }}>
              <span className="chip" style={{ background: 'var(--honey)' }}>
                {b.step ? `Lead · ${b.step}` : b.name}
                {b.when === 'bugs' ? ' (bugs)' : b.when === 'requirements' ? ' (requirements)' : ''}
              </span>
              {gated(b) && <span className="chip outline">{b.when === 'bugs' || b.id === 'investigator' || b.id === 'lead-investigate' ? 'You decide' : 'You approve'}</span>}
              {i < arr.length - 1 && <span aria-hidden="true">→</span>}
            </span>
          ))}
        <span aria-hidden="true">→</span>
        {(mode === 'manual' || (mode === 'semi' && state.config.gates.push)) && <span className="chip outline">You approve push</span>}
        <span className="chip" style={{ background: 'var(--done)' }}>Pull request</span>
      </div>
      <div className="split">
        <div className="beegrid">
          {bees.map((b, i) => (
            <button key={b.id} className={`bee${b.id === sel ? ' on' : ''}${b.enabled ? '' : ' off'}`} onClick={() => setSel(b.id)}>
              <span className="row" style={{ gap: 12, flexWrap: 'nowrap' }}>
                <span className="beehex hex" style={{ background: b.enabled ? 'var(--honey)' : 'var(--wait)' }}>{i + 1}</span>
                <span className="col" style={{ gap: 2 }}>
                  <b style={{ fontFamily: 'Space Grotesk', fontSize: 17 }}>{b.name} bee</b>
                  <span className="small muted">
                    {b.enabled ? 'On' : 'Off'} · {b.model} · {b.tools.length} tools
                    {b.pickOnly ? ' · only when picked' : b.when === 'bugs' ? ' · bugs only' : b.when === 'requirements' ? ' · requirements only' : ''}
                  </span>
                </span>
              </span>
              <span className="small">{b.role}</span>
              {how === 'lead' && STEP_BEES.includes(b.id) && <span className="small muted">Lead mode: its instructions are the Lead's {stepOf(b.id)} step.</span>}
              {how === 'separate' && b.id === 'lead' && <span className="small muted">Used when How the bees work is set to Lead bee.</span>}
            </button>
          ))}
        </div>
        <div className="right">{cur && <BeeEditor key={cur.id} bee={cur} first={bees[0]?.id === cur.id} last={bees.at(-1)?.id === cur.id} onMove={(d) => move(cur, d)} />}</div>
      </div>
    </>
  );
}

function BeeEditor({ bee, first, last, onMove }: { bee: Bee; first: boolean; last: boolean; onMove: (d: -1 | 1) => void }) {
  const { act } = useHive();
  const [b, setB] = useState(bee);
  const [sure, setSure] = useState(false);
  useEffect(() => setB(bee), [bee]);
  const dirty = JSON.stringify(b) !== JSON.stringify(bee);
  const set = <K extends keyof Bee>(k: K, v: Bee[K]) => setB({ ...b, [k]: v });
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  return (
    <aside className="panel col" aria-label="Edit bee">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{b.name} bee</h2>
        <label className="check">
          <input type="checkbox" checked={b.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          Switched on
        </label>
      </div>
      <Field label="Name">
        <input value={b.name} onChange={(e) => set('name', e.target.value)} />
      </Field>
      <Field label="Its job, in one line">
        <input value={b.role} onChange={(e) => set('role', e.target.value)} />
      </Field>
      <Field label="Brain">
        <select value={b.model} onChange={(e) => set('model', e.target.value as Model)}>
          {MODELS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Instructions">
        <textarea rows={10} value={b.instructions} onChange={(e) => set('instructions', e.target.value)} style={{ fontSize: 14, lineHeight: 1.5 }} />
      </Field>
      <fieldset className="card" style={{ padding: '8px 14px', margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700 }}>What it may use</legend>
        {(Object.keys(TOOL_LABELS) as ToolKey[]).map((t) => (
          <label key={t} className="check">
            <input type="checkbox" checked={b.tools.includes(t)} onChange={() => set('tools', toggle(b.tools, t))} />
            {TOOL_LABELS[t]}
          </label>
        ))}
        <p className="small muted">Bees never push, deploy or talk to Azure DevOps. AutoHive does that, after your approvals.</p>
      </fieldset>
      <fieldset className="card" style={{ padding: '8px 14px', margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700 }}>What it may report</legend>
        {OUTCOMES.map(([o, l]) => (
          <label key={o} className="check">
            <input type="checkbox" checked={b.outcomes.includes(o)} onChange={() => set('outcomes', toggle(b.outcomes, o))} />
            {l}
          </label>
        ))}
      </fieldset>
      <div className="grid2" style={{ gap: 12 }}>
        <Field label="Tries before it asks you">
          <input type="number" min={0} max={5} value={b.maxRetries} onChange={(e) => set('maxRetries', Math.max(0, Math.min(5, Number(e.target.value))))} />
        </Field>
        <Field label="Time limit, minutes">
          <input type="number" min={1} max={240} value={b.timeoutMin} onChange={(e) => set('timeoutMin', Math.max(1, Math.min(240, Number(e.target.value))))} />
        </Field>
      </div>
      <label className="check">
        <input type="checkbox" checked={b.gate} onChange={(e) => set('gate', e.target.checked)} />
        In Semi-auto, stop and ask me to approve after this bee
      </label>
      <fieldset className="radios">
        <legend>When does this bee work?</legend>
        <label className="check">
          <input type="radio" name="pick" checked={!b.pickOnly} onChange={() => set('pickOnly', false)} />
          Joins every task (part of the normal line)
        </label>
        {!b.pickOnly && (
          <div className="row" style={{ paddingLeft: 26, gap: 8 }}>
            <span className="small muted">For:</span>
            <select value={b.when ?? 'all'} onChange={(e) => set('when', e.target.value as Bee['when'])} style={{ maxWidth: 260 }}>
              <option value="all">every task</option>
              <option value="bugs">bugs only</option>
              <option value="requirements">new requirements and changes only</option>
            </select>
          </div>
        )}
        <label className="check">
          <input type="radio" name="pick" checked={!!b.pickOnly} onChange={() => set('pickOnly', true)} />
          Only when I pick it (New cell → One bee)
        </label>
      </fieldset>
      <div className="row">
        <button className="btn primary" disabled={!dirty} onClick={() => act(() => hive().saveBee(b), 'Bee saved.')}>
          Save bee
        </button>
        <button className="btn" disabled={dirty} onClick={() => act(async () => { const f = await hive().exportBee(b.id); if (!f) throw new Error('Export cancelled.'); }, 'Exported as a Claude Code agent file.')}>
          Export
        </button>
        <button className="btn small" disabled={first} onClick={() => onMove(-1)} aria-label="Move earlier">
          ↑
        </button>
        <button className="btn small" disabled={last} onClick={() => onMove(1)} aria-label="Move later">
          ↓
        </button>
        <button className="btn small" onClick={() => (sure ? act(() => hive().deleteBee(b.id), 'Bee deleted.') : setSure(true))}>
          {sure ? 'Click again to delete' : 'Delete'}
        </button>
      </div>
    </aside>
  );
}
