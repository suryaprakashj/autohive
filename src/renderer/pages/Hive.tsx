import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Bee, Cell, TaskTemplate } from '../../shared/types';
import { ACTIVE, cellLabel, currentBee, duration, hive, hhmm, laterLabel, money, needsYou, plannedAhead, STATUS, useHive, weekUsage } from '../api';
import { AttachArea, Field, Modal, type PendingFile } from '../components';
import { BeeChooser, StandupModal, useBeeChoice } from '../Next';
import { TaskView } from '../TaskView';
import { GetLatestButton } from '../GetLatest';
import type { WorkItemSummary } from '../../shared/types';

export function HivePage() {
  const { state, act, go, focusCell } = useHive();
  const today = new Date().toDateString();
  // Removed tasks and ones taken off the hive are in History only.
  const cells = state.cells.filter((c) => !c.hidden && c.status !== 'cancelled' && (ACTIVE.includes(c.status) || (c.finishedAt && new Date(c.finishedAt).toDateString() === today)));
  const [sel, setSel] = useState<string | null>(focusCell === 'new' ? null : focusCell);
  const [adding, setAdding] = useState(focusCell === 'new');
  useEffect(() => {
    // Ctrl+N opens the New cell window from anywhere.
    if (focusCell === 'new') setAdding(true);
  }, [focusCell]);
  const [fromBoards, setFromBoards] = useState(false);
  const [showWeek, setShowWeek] = useState(false);
  const [standup, setStandup] = useState(false);
  const week = weekUsage(state.cells, state.runs, state.projects);
  useEffect(() => {
    if (focusCell && focusCell !== 'new') setSel(focusCell);
  }, [focusCell]);
  const cur = cells.find((c) => c.id === sel) ?? cells.find(needsYou) ?? cells.find((c) => c.status === 'running') ?? cells[0];

  const now = cells.filter((c) => !c.later);
  const count = (s: string[]) => now.filter((c) => s.includes(c.status)).length;
  const needs = now.filter(needsYou).length;
  const later = cells.filter((c) => c.later).length;
  const paused = state.config.paused;

  return (
    <>
      <div className="head">
        <div>
          <h1>{needs ? `${needs} ${needs === 1 ? 'thing needs' : 'things need'} you.` : cells.length ? 'The hive is busy.' : 'The hive is quiet.'}</h1>
          <p>
            {count(['running'])} working, {count(['honey'])} ready for your review, {count(['queued'])} waiting in line{later ? `, ${later} for later` : ''} · {money(state.stats.costToday)} used today
          </p>
          {week.tasks > 0 && (
            <button className="linkbtn small week-line" onClick={() => setShowWeek(true)}>
              This week: {week.tasks} {week.tasks === 1 ? 'task' : 'tasks'} · {money(week.cost)} · average {duration(week.avgWorked)} a task (bees working)
              {week.avgWaited >= 60_000 ? `, ${duration(week.avgWaited)} waiting for you` : ''}
            </button>
          )}
          {state.cells.length > 0 && (
            <button className="linkbtn small standup-link" onClick={() => setStandup(true)} data-whatsnew="standup">
              Copy my stand-up
            </button>
          )}
        </div>
        <div className="row">
          <button className="btn" onClick={() => setFromBoards(true)} disabled={!state.projects.some((p) => p.azureProject)}>
            + From Boards
          </button>
          <button className="btn" onClick={() => act(() => hive().setPaused(!paused))}>
            {paused ? 'Wake the hive' : 'Pause the hive'}
          </button>
          <button className="btn primary" onClick={() => setAdding(true)} disabled={!state.projects.length}>
            + New cell
          </button>
        </div>
      </div>

      {paused && (
        <div className="notice row">
          <b>The hive is paused.</b>
          <span className="muted">No bee starts until you wake it.</span>
          <span className="grow" />
          <button className="btn primary" onClick={() => act(() => hive().setPaused(false))}>
            Wake the hive
          </button>
        </div>
      )}

      {!state.projects.length ? (
        <div className="empty">
          <p style={{ marginBottom: 12 }}>Add your first project so the bees know which repository to work on.</p>
          <button className="btn primary" onClick={() => go('projects')}>
            Add a project
          </button>
        </div>
      ) : !cells.length ? (
        <div className="empty">
          Pick work items assigned to you with <b>+ From Boards</b>, or add a task with <b>+ New cell</b>.
        </div>
      ) : (
        <>
          <div className="legend">
            {[
              ['var(--honey)', 'Working', ['running']],
              ['var(--need)', 'Needs you', ['approval', 'question', 'escalated']],
              ['var(--done)', 'Honey ready', ['honey']],
              ['var(--wait)', 'Waiting', ['queued']]
            ].map(([c, l, s]) => (
              <span key={l as string}>
                <span className="hex" style={{ width: 14, height: 16, background: c as string }} />
                {l as string} · {count(s as string[])}
              </span>
            ))}
            {later > 0 && (
              <span>
                <span className="hex later-hex" style={{ width: 14, height: 16 }} />
                Later · {later}
              </span>
            )}
          </div>
          <div className="hive-grid">
            <div className="hg-comb">
              <Comb cells={cells} selected={cur?.id} onPick={setSel} />
            </div>
            {cur && (
              <div className="hg-panel">
                <TaskView key={cur.id} cell={cur} onSelect={setSel} />
              </div>
            )}
            <div className="hg-buzz">
              <Buzz />
            </div>
          </div>
        </>
      )}
      {adding && (
        <NewCell
          onClose={() => {
            setAdding(false);
            if (focusCell === 'new') go('hive');
          }}
        />
      )}
      {fromBoards && <FromBoards onClose={() => setFromBoards(false)} />}
      {standup && <StandupModal onClose={() => setStandup(false)} />}
      {showWeek && (
        <Modal title="Usage this week" onClose={() => setShowWeek(false)}>
          <p className="small muted">Since Monday. Times are the bees working; waiting is the time tasks waited for you. Nothing is sent anywhere.</p>
          <table className="list">
            <thead>
              <tr>
                <th>Day</th>
                <th>Tasks</th>
                <th>Usage</th>
              </tr>
            </thead>
            <tbody>
              {week.byDay.map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td>
                  <td>{d.tasks}</td>
                  <td>{money(d.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="list">
            <thead>
              <tr>
                <th>Project</th>
                <th>Tasks</th>
                <th>Usage</th>
              </tr>
            </thead>
            <tbody>
              {week.byProject.map((p) => (
                <tr key={p.name}>
                  <td style={{ overflowWrap: 'anywhere' }}>{p.name}</td>
                  <td>{p.tasks}</td>
                  <td>{money(p.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {week.byMode.length > 0 && (
            <table className="list">
              <thead>
                <tr>
                  <th>How the bees worked</th>
                  <th>Tasks</th>
                  <th>Average time</th>
                  <th>Average usage</th>
                </tr>
              </thead>
              <tbody>
                {week.byMode.map((m) => (
                  <tr key={m.mode}>
                    <td>{m.mode}</td>
                    <td>{m.tasks}</td>
                    <td>{duration(m.avgWorked)}</td>
                    <td>{money(m.avgCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Modal>
      )}
    </>
  );
}

function Comb({ cells, selected, onPick }: { cells: Cell[]; selected?: string; onPick: (id: string) => void }) {
  const { state } = useHive();
  const ref = useRef<HTMLDivElement>(null);
  const [perRow, setPerRow] = useState(5);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPerRow(Math.max(2, Math.floor((el.clientWidth - 64) / 128))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rows: Cell[][] = [];
  for (let i = 0; i < cells.length; i += perRow) rows.push(cells.slice(i, i + perRow));
  return (
    <div className="comb-wrap" ref={ref}>
      {rows.map((r, i) => (
        <div key={i} className="comb-row" style={{ marginLeft: i % 2 ? 64 : 0, marginTop: i ? -27 : 0 }}>
          {r.map((c) => {
            const s = STATUS[c.status];
            const bee = currentBee(c, state.bees);
            const tag = c.later ? 'Later' : c.status === 'running' ? `${bee?.name ?? ''} bee` : plannedAhead(c) ? 'Planned, waiting' : s.label;
            return (
              <button key={c.id} className={`cellhex hex${c.later ? ' later' : ''}`} style={{ background: c.id === selected ? 'var(--ink)' : c.later ? 'var(--line2)' : s.color }} onClick={() => onPick(c.id)} aria-label={`${cellLabel(c)} ${c.title}, ${c.later ? `postponed ${laterLabel(c)}` : s.label}${c.stop?.why && c.status === 'escalated' ? `: ${c.stop.why}` : ''}`.trim()} title={c.later ? `Postponed ${laterLabel(c)}` : c.status === 'escalated' && c.stop?.why ? c.stop.why : undefined} aria-pressed={c.id === selected}>
                <span className={`hex${c.later ? ' later-in' : /--(honey|need|done)/.test(s.color) ? ' bright' : ''}`} style={c.later ? undefined : { background: s.color }}>
                  {c.later && (
                    <span className="hex-clock" aria-hidden>
                      🕒
                    </span>
                  )}
                  {cellLabel(c) && <b>{cellLabel(c)}</b>}
                  <span className="t">{c.title}</span>
                  <span className="g">{tag}</span>
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Buzz() {
  const { state } = useHive();
  return (
    <section className="buzz" style={{ borderTop: '1px solid var(--line)', paddingTop: 16 }}>
      <h2 style={{ fontSize: 20, marginBottom: 6 }}>Buzz</h2>
      {state.events.slice(0, 10).map((e) => (
        <p key={e.id}>
          <time>{hhmm(e.at)}</time>
          {e.text}
        </p>
      ))}
      {!state.events.length && <p className="muted">Things the bees do show up here.</p>}
    </section>
  );
}

/** A task that asks for a whole project or codebase to be analysed, documented or summarised. */
export const wholeProject = (t: string) =>
  /\b(entire|whole|complete|full|all of the|comprehensive)\b[^.\n]{0,60}\b(project|projects|solution|codebase|code base|repo|repository|application|system|modules)\b/i.test(t) ||
  /\b(analy[sz]e|analysis|document|summar[iy]\w*|onboarding)\b[^.\n]{0,40}\b(every|all)\b[^.\n]{0,30}\b(files?|projects?|modules?)\b/i.test(t);

function NewCell({ onClose }: { onClose: () => void }) {
  const { state, act } = useHive();
  const [project, setProject] = useState(state.projects[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [wi, setWi] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [fetching, setFetching] = useState(false);
  const proj = state.projects.find((p) => p.id === project);
  const linked = !!proj?.azureProject;
  const [syncBefore, setSyncBefore] = useState<boolean>(proj?.syncBeforeTask ?? true);
  useEffect(() => setSyncBefore(proj?.syncBeforeTask ?? true), [project]);
  const choice = useBeeChoice(proj?.defaultBees);
  useEffect(() => choice.reset(proj?.defaultBees), [project]);
  const enabledBees = choice.enabled;
  const [logTime, setLogTime] = useState('');
  const hasLog = files.some((f) => /\.(log|txt|out|trace)$/i.test(f.name));
  const [kind, setKind] = useState<'auto' | 'bug' | 'req'>('auto');
  const [depth, setDepth] = useState<'auto' | 'quick' | 'full'>('auto');
  const templates = state.config.templates ?? [];
  const [tpl, setTpl] = useState('');
  const [savingTpl, setSavingTpl] = useState<string | null>(null);
  const useTemplate = (id: string) => {
    setTpl(id);
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setKind(t.kind);
    const ids = (t.beeIds?.length ? t.beeIds : t.beeId ? [t.beeId] : []).filter((id) => enabledBees.some((b) => b.id === id));
    choice.reset(ids);
    if (t.title) setTitle(t.title);
    if (t.description) setDesc(t.description);
  };
  const saveTemplate = async (name: string) => {
    const t: TaskTemplate = { id: `t${Date.now().toString(36)}`, name: name.trim(), kind, beeIds: choice.ids, title, description: desc };
    if (await act(() => hive().saveConfig({ templates: [...templates, t] }), `Template "${t.name}" saved.`)) {
      setSavingTpl(null);
      setTpl(t.id);
    }
  };
  const fetchIt = async () => {
    setFetching(true);
    await act(async () => {
      const w = await hive().fetchWorkItem(project, Number(wi));
      setTitle(w.title);
      setDesc(w.description);
    });
    setFetching(false);
  };
  return (
    <Modal title="New cell" onClose={onClose}>
      <p className="muted">Give the bees a task. Type a work item number to fill it in from Boards, or write it yourself.</p>
      {templates.length > 0 && (
        <Field label="Start from a template (optional)">
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <select className="grow" value={tpl} onChange={(e) => useTemplate(e.target.value)}>
              <option value="">No template</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            {tpl && (
              <button
                className="btn small"
                title="Delete this template"
                onClick={() => act(() => hive().saveConfig({ templates: templates.filter((t) => t.id !== tpl) }), 'Template deleted.').then(() => setTpl(''))}
              >
                Delete
              </button>
            )}
          </div>
        </Field>
      )}
      <Field label="Project">
        <select value={project} onChange={(e) => setProject(e.target.value)}>
          {state.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      {proj && proj.vcs !== 'folder' && <SyncLine projectId={proj.id} syncBefore={syncBefore} onSyncBefore={setSyncBefore} />}
      <Field label="Work item number" hint={linked ? 'Fetch fills in the title and description from Azure Boards.' : 'Optional. Link this project to Azure DevOps to fetch work items.'}>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <input className="input grow" value={wi} onChange={(e) => setWi(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="4821" />
          <button className="btn" disabled={!wi || !linked || fetching} onClick={fetchIt}>
            {fetching ? 'Fetching…' : 'Fetch'}
          </button>
        </div>
      </Field>
      <Field label="Title">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Login fails when the email has capital letters" />
      </Field>
      <AttachArea files={files} onChange={setFiles}>
        <Field label="What should be done" hint="Include acceptance criteria if you have them. A work item's own attachments and pictures come along by themselves.">
          <textarea rows={6} value={desc} onChange={(e) => setDesc(e.target.value)} />
        </Field>
      </AttachArea>
      {wholeProject(`${title}\n${desc}`) && (
        <div className="notice small" role="note">
          <b>This asks the bees to go through a whole project.</b> They read thousands of files for that, which can use $20 or more of Claude usage in one step. One module, one screen or one flow costs far less. Your usage limit of {state.config.maxCostPerTaskUsd ? `$${state.config.maxCostPerTaskUsd.toFixed(2)} per task` : 'per task (none set: set one in Settings)'} stops it if it gets there.
        </div>
      )}
      <Field label="Who does this task?">
        <BeeChooser c={choice} projectId={project} />
      </Field>
      {choice.who === 'all' && (
        <div className="grid2" style={{ gap: 12 }}>
          <Field label="Kind of task">
            <select value={kind} onChange={(e) => setKind(e.target.value as 'auto' | 'bug' | 'req')}>
              <option value="auto">Let Triage decide</option>
              <option value="bug">Bug: find the cause first</option>
              <option value="req">New requirement or change</option>
            </select>
          </Field>
          {kind !== 'req' && (
            <Field label="How deep? (bugs)">
              <select value={depth} onChange={(e) => setDepth(e.target.value as 'auto' | 'quick' | 'full')}>
                <option value="auto">Let the bees decide</option>
                <option value="quick">Quick fix: give me the cause and the fix</option>
                <option value="full">Full investigation</option>
              </select>
            </Field>
          )}
        </div>
      )}
      {hasLog && (
        <Field label="When did it happen? (optional)" hint="Errors in the attached log near this time come first, e.g. 10:40.">
          <input value={logTime} onChange={(e) => setLogTime(e.target.value.replace(/[^\d:.]/g, '').slice(0, 5))} placeholder="10:40" inputMode="numeric" style={{ maxWidth: 140 }} />
        </Field>
      )}
      <div className="row">
        <button
          className="btn primary"
          disabled={(!title.trim() && !(wi && linked)) || !project || (choice.who === 'choose' && !choice.ids?.length)}
          onClick={async () =>
            (await act(async () => {
              const id = await hive().newCell(project, title, desc, wi ? Number(wi) : null, {
                beeIds: choice.ids,
                isBug: choice.who === 'choose' || kind === 'auto' ? undefined : kind === 'bug',
                syncBefore: syncBefore === (proj?.syncBeforeTask ?? true) ? undefined : syncBefore,
                depth: choice.who === 'choose' || kind === 'req' ? undefined : depth,
                logTime: hasLog && logTime.trim() ? logTime.trim() : undefined
              });
              if (files.length) await hive().addAttachments(id, files.map((f) => ({ name: f.name, data: f.data })));
            }, 'Added to the hive.')) && onClose()
          }
        >
          Add to the hive
        </button>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        {savingTpl === null ? (
          <button className="linkbtn small" style={{ marginLeft: 'auto' }} onClick={() => setSavingTpl('')} disabled={!desc.trim() && !title.trim()}>
            Save as template
          </button>
        ) : (
          <span className="row" style={{ marginLeft: 'auto', flexWrap: 'nowrap' }}>
            <input className="input" style={{ minHeight: 32, width: 200 }} placeholder="Template name" value={savingTpl} autoFocus onChange={(e) => setSavingTpl(e.target.value)} />
            <button className="btn small" disabled={!savingTpl.trim()} onClick={() => saveTemplate(savingTpl)}>
              Save
            </button>
          </span>
        )}
      </div>
    </Modal>
  );
}

/** What a bee may do, in plain words. */
export function canDo(b: Bee): string {
  const words: Record<string, string> = { read: 'read the code', search: 'search it', edit: 'edit files', build: 'build and run tests', gitRead: 'read the history' };
  const list = b.tools.map((t) => words[t]).filter(Boolean);
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? 'only read';
}

/** How fresh the project's code is, with Sync now and the choice to sync before this task. */
function SyncLine({ projectId, syncBefore, onSyncBefore }: { projectId: string; syncBefore: boolean; onSyncBefore: (v: boolean) => void }) {
  const { state } = useHive();
  const p = state.projects.find((x) => x.id === projectId);
  if (!p) return null;
  const when = p.lastSync ? new Date(p.lastSync.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  return (
    <div className="syncline">
      <span className={`small${p.lastSync && !p.lastSync.ok ? ' bad' : ''}`} title={p.lastSync?.message}>
        {when ? (
          <>
            Last synced: <b>{when}</b> {p.lastSync!.ok ? '✓' : '· failed'}
          </>
        ) : (
          'Not synced from AutoHive yet'
        )}
      </span>
      <GetLatestButton projectId={projectId} label="Sync now" />
      <label className="check small" style={{ marginLeft: 'auto' }}>
        <input type="checkbox" checked={syncBefore} onChange={(e) => onSyncBefore(e.target.checked)} />
        Sync before this task starts
      </label>
    </div>
  );
}

function FromBoards({ onClose }: { onClose: () => void }) {
  const { state, act } = useHive();
  const linked = state.projects.filter((p) => p.azureProject);
  const [project, setProject] = useState(linked[0]?.id ?? '');
  const [items, setItems] = useState<WorkItemSummary[] | null>(null);
  const [err, setErr] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState('');
  const proj = state.projects.find((p) => p.id === project);
  const choice = useBeeChoice(proj?.defaultBees);
  useEffect(() => {
    choice.reset(proj?.defaultBees);
    setItems(null);
    setErr('');
    setPicked(new Set());
    if (project) hive().myWorkItems(project).then(setItems).catch((e) => setErr((e as Error).message));
  }, [project]);
  const shown = (items ?? []).filter((w) => !filter || `${w.id} ${w.title} ${w.type}`.toLowerCase().includes(filter.toLowerCase()));
  const toggle = (id: number) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  return (
    <Modal title="My work items" onClose={onClose}>
      <p className="muted">Open work items assigned to you. Tick the ones the bees should take.</p>
      <div className="grid2" style={{ gap: 12 }}>
        <Field label="Project">
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            {linked.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Search">
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Number or words" />
        </Field>
      </div>
      <div className="card" style={{ padding: 0, maxHeight: 360, overflowY: 'auto' }}>
        {!items && !err && <p className="muted" style={{ padding: 14 }}>Reading Azure Boards…</p>}
        {err && <p className="bad" style={{ padding: 14 }}>{err}</p>}
        {items && !shown.length && <p className="muted" style={{ padding: 14 }}>No open work items assigned to you here.</p>}
        {shown.map((w) => (
          <label key={w.id} className="check" style={{ padding: '8px 14px', borderBottom: '1px solid var(--line)', opacity: w.inHive ? 0.55 : 1 }}>
            <input type="checkbox" disabled={w.inHive} checked={picked.has(w.id)} onChange={() => toggle(w.id)} />
            <span className="col" style={{ gap: 1 }}>
              <span style={{ fontWeight: 600 }}>
                #{w.id} {w.title}
              </span>
              <span className="small muted">
                {w.type} · {w.state}
                {w.inHive ? ' · already in the hive' : ''}
              </span>
            </span>
          </label>
        ))}
      </div>
      <Field label="Who does these tasks?">
        <BeeChooser c={choice} projectId={project} />
      </Field>
      <div className="row">
        <button
          className="btn primary"
          disabled={!picked.size || (choice.who === 'choose' && !choice.ids?.length)}
          onClick={async () => (await act(() => hive().sendWorkItems(project, [...picked], { beeIds: choice.ids }), `Sent ${picked.size} to the bees.`)) && onClose()}
        >
          Send {picked.size || ''} to the bees
        </button>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
