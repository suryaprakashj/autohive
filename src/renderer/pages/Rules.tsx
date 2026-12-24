import { useEffect, useState } from 'react';
import { BUILT_IN_RULES, builtInRules, ruleApplies, type Config, type Project, type Rule } from '../../shared/types';
import { hive, useHive } from '../api';
import { useWording, WordingCompare } from '../Wording';
import { Field, Modal } from '../components';

const scopeText = (r: Rule, projects: Project[]) =>
  r.scope === 'all'
    ? 'All projects'
    : r.scope === 'tfvc'
      ? 'All TFVC projects'
      : r.scope === 'git'
        ? 'All Git projects'
        : projects.filter((p) => r.projectIds.includes(p.id)).map((p) => p.name).join(', ') || 'No project yet';

/** Does the rule reach this project (whether or not it is switched off there)? */
const reaches = (r: Rule, p: Project) => ruleApplies({ ...r, enabled: true, offFor: [] }, p);

/** Built-in rules AutoHive also enforces in its code: deleting the rule changes what the bees are told, not what they may do. */
const ENFORCED = ['builtin-vcs', 'builtin-mail', 'builtin-other'];

type BuiltIn = ReturnType<typeof builtInRules>[number];

/** A built-in rule: edit its wording, switch it off for a project, delete it, restore the original. */
function BuiltInCard({ r, project, onEdit, onDelete }: { r: BuiltIn; project?: Project; onEdit: () => void; onDelete: () => void }) {
  const { state, act } = useHive();
  const edits = state.config.builtInRules ?? {};
  const set = (patch: Config['builtInRules'][string], ok: string) => act(() => hive().saveConfig({ builtInRules: { ...edits, [r.id]: { ...(edits[r.id] ?? {}), ...patch } } }), ok);
  const off = !!project && !!r.offFor?.includes(project.id);
  return (
    <li className={`rcard builtin${off ? ' off' : ''}`}>
      <span className="rtext">{r.text}</span>
      <span className="small muted row" style={{ gap: 6 }}>
        <span className="chip outline">Built-in</span>
        {r.edited && <span className="chip outline">edited</span>}
        <span>
          {scopeText(r, state.projects)} · all bees{off ? ' · off for this project' : ''}
        </span>
      </span>
      <span className="row" style={{ gap: 6 }}>
        <button className="btn small" onClick={onEdit}>
          Edit
        </button>
        {project && (
          <button
            className="btn small"
            onClick={() =>
              set({ offFor: off ? (r.offFor ?? []).filter((x) => x !== project.id) : [...(r.offFor ?? []), project.id] }, off ? 'Rule on for this project.' : 'Rule off for this project.')
            }
          >
            {off ? 'On for this project' : 'Off for this project'}
          </button>
        )}
        {r.edited && (
          <button className="btn small" onClick={() => set({ text: undefined }, 'The original wording is back.')}>
            Restore original
          </button>
        )}
        <button className="btn small" onClick={onDelete}>
          Delete
        </button>
      </span>
    </li>
  );
}

/** Built-in rules you deleted, to bring back. */
function DeletedBuiltIns() {
  const { state, act } = useHive();
  const [open, setOpen] = useState(false);
  const edits = state.config.builtInRules ?? {};
  const gone = BUILT_IN_RULES.filter((r) => edits[r.id]?.deleted);
  if (!gone.length) return null;
  return (
    <div className="col" style={{ gap: 6 }}>
      <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'} deleted built-in rules ({gone.length})
      </button>
      {open && (
        <ul className="rlist">
          {gone.map((r) => (
            <li key={r.id} className="rcard off">
              <span className="rtext">{edits[r.id]?.text || r.text}</span>
              <span className="row" style={{ gap: 6 }}>
                <button className="btn small" onClick={() => act(() => hive().saveConfig({ builtInRules: { ...edits, [r.id]: { ...edits[r.id], deleted: false } } }), 'Rule restored.')}>
                  Restore
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const newRule = (projectIds: string[] = []): Rule => ({ id: `r${Date.now().toString(36)}`, text: '', scope: projectIds.length ? 'projects' : 'all', projectIds, beeIds: [], enabled: true });

/**
 * Rules the bees follow. "By project": every rule a project gets (AutoHive's own, locked, and
 * yours), with assign, create, edit, switch off and remove for that project. "All rules": your
 * library, shared between projects.
 */
export function RulesPage() {
  const { state, act, focusCell } = useHive();
  const rules = state.config.rules ?? [];
  const [tab, setTab] = useState<'project' | 'all'>('project');
  const [pid, setPid] = useState<string | null>(focusCell && state.projects.some((p) => p.id === focusCell) ? focusCell : state.projects[0]?.id ?? null);
  const [edit, setEdit] = useState<Rule | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [editBuiltIn, setEditBuiltIn] = useState<BuiltIn | null>(null);
  const [deletingBuiltIn, setDeletingBuiltIn] = useState<BuiltIn | null>(null);
  const builtIns = builtInRules(state.config.builtInRules);
  const builtInEdits = state.config.builtInRules ?? {};
  useEffect(() => {
    // Opened from a project's "Manage rules": show that project.
    if (focusCell && state.projects.some((p) => p.id === focusCell)) {
      setPid(focusCell);
      setTab('project');
    }
  }, [focusCell]);
  const save = (next: Rule[], ok: string) => act(() => hive().saveConfig({ rules: next }), ok);
  const put = (r: Rule, ok: string) => save(rules.some((x) => x.id === r.id) ? rules.map((x) => (x.id === r.id ? r : x)) : [...rules, r], ok);
  const beeName = (id: string) => state.bees.find((b) => b.id === id)?.name ?? id;
  const beesText = (r: Rule) => (r.beeIds.length ? r.beeIds.map(beeName).join(', ') : 'all bees');
  const project = state.projects.find((p) => p.id === pid) ?? null;
  const usedBy = (r: Rule) => state.projects.filter((p) => reaches(r, p));

  return (
    <>
      <div className="head">
        <div>
          <h1>Rules</h1>
          <p>Rules the bees always follow. The Reviewer checks them and sends work back if one is broken. If a task asks for something a rule forbids, the bee stops and asks you.</p>
        </div>
        <div className="tabs" role="tablist" aria-label="View">
          <button role="tab" aria-selected={tab === 'project'} className={tab === 'project' ? 'on' : ''} onClick={() => setTab('project')}>
            By project
          </button>
          <button role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>
            All rules ({rules.length})
          </button>
        </div>
      </div>

      {tab === 'project' ? (
        state.projects.length === 0 ? (
          <div className="empty">Add a project first (Projects → Add project); then give it rules here.</div>
        ) : (
          <div className="split">
            <div style={{ flex: '1 1 240px', maxWidth: 300 }}>
              <ul className="plist-mini" aria-label="Projects">
                {state.projects.map((p) => {
                  const n = builtIns.filter((r) => reaches(r, p)).length + rules.filter((r) => reaches(r, p)).length;
                  return (
                    <li key={p.id}>
                      <button className={p.id === pid ? 'on' : ''} onClick={() => setPid(p.id)} aria-pressed={p.id === pid}>
                        <span style={{ overflowWrap: 'anywhere' }}>
                          <b>{p.name}</b>
                          <span className="small muted" style={{ display: 'block' }}>
                            {p.vcs === 'tfvc' ? 'TFVC' : p.vcs === 'git' ? 'Git' : 'Folder'}
                          </span>
                        </span>
                        <span className="chip">{n}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
            {project && (
              <div className="col" style={{ flex: '999 1 480px', gap: 18 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <h2 style={{ fontSize: 22, overflowWrap: 'anywhere' }}>{project.name}</h2>
                  <div className="row">
                    <button className="btn" onClick={() => setAssigning(true)} disabled={!rules.some((r) => !reaches(r, project))}>
                      + Assign an existing rule
                    </button>
                    <button className="btn primary" onClick={() => setEdit(newRule([project.id]))}>
                      + New rule for this project
                    </button>
                  </div>
                </div>

                <section className="col" style={{ gap: 8 }}>
                  <h3>Built-in</h3>
                  <ul className="rlist">
                    {builtIns
                      .filter((r) => reaches(r, project))
                      .map((r) => (
                        <BuiltInCard key={r.id} r={r} project={project} onEdit={() => setEditBuiltIn(r)} onDelete={() => setDeletingBuiltIn(r)} />
                      ))}
                  </ul>
                  <DeletedBuiltIns />
                </section>

                <section className="col" style={{ gap: 8 }}>
                  <h3>Your rules for this project</h3>
                  {rules.filter((r) => reaches(r, project)).length === 0 && <div className="empty">No rules of your own here yet. Create one, or assign one you made for another project.</div>}
                  <ul className="rlist">
                    {rules
                      .filter((r) => reaches(r, project))
                      .map((r) => {
                        const off = !!r.offFor?.includes(project.id) || !r.enabled;
                        const inherited = r.scope !== 'projects';
                        return (
                          <li key={r.id} className={`rcard${off ? ' off' : ''}`}>
                            <span className="rtext">{r.text}</span>
                            <span className="small muted">
                              {inherited ? `${scopeText(r, state.projects)} (comes with every such project)` : `Assigned to ${scopeText(r, state.projects)}`} · {beesText(r)}
                              {!r.enabled ? ' · switched off everywhere' : r.offFor?.includes(project.id) ? ' · off for this project' : ''}
                            </span>
                            <span className="row" style={{ gap: 6 }}>
                              <button className="btn small" onClick={() => setEdit(r)}>
                                Edit
                              </button>
                              {r.enabled && (
                                <button
                                  className="btn small"
                                  onClick={() =>
                                    put(
                                      { ...r, offFor: r.offFor?.includes(project.id) ? r.offFor.filter((x) => x !== project.id) : [...(r.offFor ?? []), project.id] },
                                      r.offFor?.includes(project.id) ? 'Rule on for this project.' : 'Rule off for this project.'
                                    )
                                  }
                                >
                                  {r.offFor?.includes(project.id) ? 'On for this project' : 'Off for this project'}
                                </button>
                              )}
                              {!inherited && (
                                <button className="btn small" onClick={() => put({ ...r, projectIds: r.projectIds.filter((x) => x !== project.id) }, 'Removed from this project. The rule stays in All rules.')}>
                                  Remove from this project
                                </button>
                              )}
                            </span>
                          </li>
                        );
                      })}
                  </ul>
                </section>
              </div>
            )}
          </div>
        )
      ) : (
        <section className="col" style={{ gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <p className="muted">Your rule library. A rule can be used by several projects; editing it changes it for all of them.</p>
            <button className="btn primary" onClick={() => setEdit(newRule())}>
              + New rule
            </button>
          </div>
          <h3>Built-in</h3>
          <ul className="rlist">
            {builtIns.map((r) => (
              <BuiltInCard key={r.id} r={r} onEdit={() => setEditBuiltIn(r)} onDelete={() => setDeletingBuiltIn(r)} />
            ))}
          </ul>
          <DeletedBuiltIns />
          <h3>Your rules</h3>
          {rules.length === 0 && <div className="empty">No rules yet. Create one here, or click “Save as rule” next to a limit in a task.</div>}
          <ul className="rlist">
            {rules.map((r) => {
              const used = usedBy(r);
              return (
                <li key={r.id} className={`rcard${r.enabled ? '' : ' off'}`}>
                  <span className="rtext">{r.text}</span>
                  <span className="small muted">
                    {scopeText(r, state.projects)} · {beesText(r)} · used by {used.length ? used.map((p) => p.name).join(', ') : 'no project'}
                    {r.enabled ? '' : ' · switched off'}
                  </span>
                  <span className="row" style={{ gap: 6 }}>
                    <label className="check small">
                      <input type="checkbox" checked={r.enabled} onChange={(e) => put({ ...r, enabled: e.target.checked }, e.target.checked ? 'Rule switched on.' : 'Rule switched off.')} />
                      On
                    </label>
                    <button className="btn small" onClick={() => setEdit(r)}>
                      Edit
                    </button>
                    <button className="btn small" onClick={() => (used.length ? setDeleting(r) : save(rules.filter((x) => x.id !== r.id), 'Rule deleted.'))}>
                      Delete
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {edit && <RuleEditor rule={edit} onCancel={() => setEdit(null)} onSave={async (r) => (await put(r, 'Rule saved.')) && setEdit(null)} />}
      {assigning && project && (
        <Modal title={`Assign a rule to ${project.name}`} onClose={() => setAssigning(false)}>
          <p className="muted">Rules you made for other projects. The rule stays the same everywhere it is used.</p>
          <ul className="rlist">
            {rules
              .filter((r) => !reaches(r, project))
              .map((r) => (
                <li key={r.id} className="rcard">
                  <span className="rtext">{r.text}</span>
                  <span className="small muted">Now: {scopeText(r, state.projects)} · {beesText(r)}</span>
                  <span>
                    <button
                      className="btn small primary"
                      onClick={async () => {
                        if (await put({ ...r, scope: 'projects', projectIds: [...new Set([...r.projectIds, project.id])] }, `Assigned to ${project.name}.`)) setAssigning(false);
                      }}
                    >
                      Assign
                    </button>
                  </span>
                </li>
              ))}
          </ul>
        </Modal>
      )}
      {deleting && (
        <Modal title="Delete this rule?" onClose={() => setDeleting(null)}>
          <p>
            “{deleting.text}” is used by <b>{usedBy(deleting).map((p) => p.name).join(', ')}</b>. Deleting removes it from all of them.
          </p>
          <div className="row">
            <button
              className="btn danger"
              onClick={async () => {
                if (await save(rules.filter((x) => x.id !== deleting.id), 'Rule deleted.')) setDeleting(null);
              }}
            >
              Delete everywhere
            </button>
            <button className="btn" onClick={() => setDeleting(null)}>
              Keep it
            </button>
          </div>
        </Modal>
      )}
      {editBuiltIn && <BuiltInEditor rule={editBuiltIn} onDone={() => setEditBuiltIn(null)} />}
      {deletingBuiltIn && (
        <Modal title="Delete this built-in rule?" onClose={() => setDeletingBuiltIn(null)}>
          <p>“{deletingBuiltIn.text}”</p>
          <p className="notice">
            {ENFORCED.includes(deletingBuiltIn.id)
              ? 'AutoHive also enforces this in its own code. Deleting the rule changes what the bees are told, not what they are allowed to do.'
              : 'This rule is an instruction only. After you delete it, the bees will no longer be told this.'}{' '}
            You can bring it back any time from “Show deleted built-in rules”.
          </p>
          <div className="row">
            <button
              className="btn danger"
              onClick={async () => {
                if (await act(() => hive().saveConfig({ builtInRules: { ...builtInEdits, [deletingBuiltIn.id]: { ...(builtInEdits[deletingBuiltIn.id] ?? {}), deleted: true } } }), 'Built-in rule deleted.')) setDeletingBuiltIn(null);
              }}
            >
              Delete
            </button>
            <button className="btn" onClick={() => setDeletingBuiltIn(null)}>
              Keep it
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** Edit a built-in rule's wording (with the same wording check as your own rules). */
function BuiltInEditor({ rule, onDone }: { rule: BuiltIn; onDone: () => void }) {
  const { state, act } = useHive();
  const [text, setText] = useState(rule.text);
  const w = useWording();
  const edits = state.config.builtInRules ?? {};
  const keep = async (t: string) => {
    const same = t.trim() === (rule.original ?? '').trim();
    if (await act(() => hive().saveConfig({ builtInRules: { ...edits, [rule.id]: { ...(edits[rule.id] ?? {}), text: same ? undefined : t.trim() } } }), 'Built-in rule saved.')) onDone();
  };
  const save = async () => {
    const t = text.trim();
    if (t === rule.text.trim()) return onDone();
    if (!(await w.ask(t))) await keep(t);
  };
  if (w.offer)
    return (
      <Modal title="Check the wording" onClose={onDone} wide>
        <WordingCompare typed={w.offer.typed} suggested={w.offer.suggested} note={w.offer.note} onSuggested={(t) => w.setOffer({ ...w.offer!, suggested: t })} onSave={(t) => void keep(t)} onBack={w.clear} />
      </Modal>
    );
  return (
    <Modal title="Edit built-in rule" onClose={onDone}>
      <Field label="The rule" hint={rule.edited ? `Original: ${rule.original}` : 'AutoHive’s original wording. Your version replaces it for every project.'}>
        <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </Field>
      <div className="row">
        <button className="btn primary" disabled={!text.trim() || w.busy} onClick={() => void save()}>
          {w.busy ? 'Checking the wording…' : 'Save rule'}
        </button>
        <button className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

function RuleEditor({ rule, onSave, onCancel }: { rule: Rule; onSave: (r: Rule) => void; onCancel: () => void }) {
  const { state } = useHive();
  const [r, setR] = useState<Rule>(rule);
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const bees = [...state.bees].sort((a, b) => a.order - b.order);
  const isNew = !(state.config.rules ?? []).some((x) => x.id === rule.id);
  const w = useWording();
  /** Save: if the words changed, Claude suggests a clear wording first. */
  const save = async () => {
    const text = r.text.trim();
    if (!isNew && text === rule.text.trim()) return onSave({ ...r, text });
    if (!(await w.ask(text))) onSave({ ...r, text });
  };
  if (w.offer)
    return (
      <Modal title="Check the wording" onClose={onCancel} wide>
        <p className="small muted">The bees read this rule in every task it applies to, so clear words help. Choose which wording to save.</p>
        <WordingCompare
          typed={w.offer.typed}
          suggested={w.offer.suggested}
          note={w.offer.note}
          onSuggested={(t) => w.setOffer({ ...w.offer!, suggested: t })}
          onSave={(text) => onSave({ ...r, text })}
          onBack={() => {
            setR({ ...r, text: w.offer!.typed });
            w.clear();
          }}
        />
      </Modal>
    );
  return (
    <Modal title={isNew ? 'New rule' : 'Edit rule'} onClose={onCancel}>
      <Field label="The rule, in plain words" hint="Write it as you would say it. When you save, AutoHive suggests a clear wording and you choose.">
        <textarea rows={4} value={r.text} onChange={(e) => setR({ ...r, text: e.target.value })} autoFocus />
      </Field>
      {!isNew && (
        <div>
          <button className="linkbtn small" disabled={w.busy || !r.text.trim()} onClick={() => void w.ask(r.text.trim(), true)}>
            {w.busy ? 'Asking Claude…' : 'Improve wording'}
          </button>
        </div>
      )}
      <Field label="Applies to">
        <select value={r.scope} onChange={(e) => setR({ ...r, scope: e.target.value as Rule['scope'] })}>
          <option value="projects">The projects I tick</option>
          <option value="all">All projects (also new ones)</option>
          <option value="tfvc">All TFVC projects</option>
          <option value="git">All Git projects</option>
        </select>
      </Field>
      {r.scope === 'projects' && (
        <div className="col" style={{ gap: 2 }}>
          {state.projects.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={r.projectIds.includes(p.id)} onChange={() => setR({ ...r, projectIds: toggle(r.projectIds, p.id) })} />
              {p.name}
            </label>
          ))}
        </div>
      )}
      <Field label="For which bees" hint="Leave all unticked for every bee.">
        <div className="grid4" style={{ gap: 2 }}>
          {bees.map((b) => (
            <label key={b.id} className="check">
              <input type="checkbox" checked={r.beeIds.includes(b.id)} onChange={() => setR({ ...r, beeIds: toggle(r.beeIds, b.id) })} />
              {b.name}
            </label>
          ))}
        </div>
      </Field>
      <label className="check">
        <input type="checkbox" checked={r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked })} />
        Switched on
      </label>
      <div className="row">
        <button className="btn primary" disabled={!r.text.trim() || w.busy} onClick={() => void save()}>
          {w.busy ? 'Checking the wording…' : 'Save rule'}
        </button>
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
