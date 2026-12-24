import { useEffect, useState } from 'react';
import type { ConnectedProject, FolderInfo, PickUpMode, Project, ProjectNote, ToolCheck } from '../../shared/types';
import { rulesFor } from '../../shared/types';
import { normalizeProject } from '../../shared/types';
import { hive, useHive } from '../api';
import { Field } from '../components';
import { GetLatestButton } from '../GetLatest';

const TYPES = ['Bug', 'User Story', 'Product Backlog Item', 'Task', 'Issue'];

export const blank = (): Project =>
  normalizeProject({
    id: `p${Date.now().toString(36)}`,
    vcs: 'git',
    workMode: 'separate',
    pickUpMode: 'manual',
    pickUpTypes: ['Bug', 'User Story', 'Product Backlog Item', 'Task']
  });

const VCS_LABEL = { git: 'Git repository', tfvc: 'TFVC workspace (Team Foundation)', folder: 'Plain folder (no version control found)' };

export function ProjectsPage() {
  const { state } = useHive();
  const [edit, setEdit] = useState<Project | null>(state.projects.length ? null : blank());
  return (
    <>
      <div className="head">
        <div>
          <h1>Projects</h1>
          <p>A project is a folder on this PC (Git or TFVC), linked to its Azure DevOps project for work items.</p>
        </div>
        <button className="btn primary" onClick={() => setEdit(blank())}>
          + Add project
        </button>
      </div>
      <div className={`split master${edit ? ' has-detail' : ''}`}>
        <div className="left">
          {state.projects.length ? (
            <ul className="plist" aria-label="Projects">
              {state.projects.map((p) => (
                <li key={p.id} className={`pcard${edit?.id === p.id ? ' on' : ''}`}>
                  <div className="pcard-main">
                    <div className="row" style={{ gap: 8 }}>
                      <b className="pname">{p.name}</b>
                      <span className="chip">{p.vcs === 'tfvc' ? 'TFVC' : p.vcs === 'git' ? 'Git' : 'Folder'}</span>
                      {p.profile.kinds.map((k) => (
                        <span key={k} className="chip light">{k}</span>
                      ))}
                      {!p.enabled && <span className="chip" style={{ background: 'var(--wait)' }}>Switched off</span>}
                    </div>
                    <code className="path">{breakPath(p.repoPath)}</code>
                    <div className="small muted">
                      {[p.azureCollection.split('/').pop(), p.azureProject || 'No Azure project', p.azureRepo].filter(Boolean).join(' · ')}
                    </div>
                    <div className="small">
                      Bees work {p.workMode === 'direct' ? 'in the folder' : 'in their own branch'}
                      {p.vcs === 'git' && (p.workMode === 'direct' ? p.workBranch : p.defaultBranch) && (
                        <>
                          {' '}· {p.workMode === 'direct' ? 'working branch' : 'base branch'} <code>{p.workMode === 'direct' ? p.workBranch : p.defaultBranch}</code>
                        </>
                      )}
                    </div>
                    {p.vcs === 'tfvc' && <span className="pal-line">🔒 PAL database: read only. Bees never change it.</span>}
                    {p.lastSync && <SyncLine sync={p.lastSync} />}
                  </div>
                  <div className="pcard-actions">
                    <button className="btn small" onClick={() => setEdit(p)}>
                      Edit
                    </button>
                    <GetLatestButton projectId={p.id} label="Sync" />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">No projects yet.</div>
          )}
        </div>
        {edit && (
          <div className="right wide">
            <ProjectEditor key={edit.id} project={edit} isNew={!state.projects.some((p) => p.id === edit.id)} onDone={() => setEdit(null)} />
          </div>
        )}
      </div>
    </>
  );
}

/** Long Windows paths wrap at the backslashes, not in the middle of a name. */
export function breakPath(p: string) {
  return p.split(/(?<=[\\/])/).map((part, i) => (
    <span key={i}>
      {part}
      <wbr />
    </span>
  ));
}

function SyncLine({ sync }: { sync: NonNullable<Project['lastSync']> }) {
  const [open, setOpen] = useState(false);
  const when = new Date(sync.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const long = sync.message.length > 140;
  return (
    <div className={`small sync-line${sync.ok ? '' : ' failed'}`}>
      <span className={open || !long ? '' : 'clamp2'}>
        <b>{sync.ok ? 'Synced' : 'Sync failed'}</b> · {when}: {sync.message}
      </span>
      {long && (
        <button className="linkbtn" onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

export function ProjectEditor({ project, isNew, onDone }: { project: Project; isNew: boolean; onDone: () => void }) {
  const { state, act } = useHive();
  const [p, setP] = useState(project);
  const [collections, setCollections] = useState<string[]>(project.azureCollection ? [project.azureCollection] : []);
  const [azProjects, setAzProjects] = useState<string[]>(project.azureProject ? [project.azureProject] : []);
  const [repos, setRepos] = useState<{ id: string; name: string; defaultBranch: string }[]>(project.azureRepoId ? [{ id: project.azureRepoId, name: project.azureRepo, defaultBranch: project.defaultBranch }] : []);
  const [tools, setTools] = useState<ToolCheck[]>([]);
  const [sure, setSure] = useState(false);
  const [folderInfo, setFolderInfo] = useState<FolderInfo | null>(null);
  const [branches, setBranches] = useState<{ current: string; local: string[]; remote: string[] }>({ current: '', local: [], remote: [] });
  useEffect(() => {
    if (p.repoPath && p.vcs === 'git') void hive().listBranches(p.repoPath).then(setBranches).catch(() => undefined);
  }, [p.repoPath, p.vcs]);
  const [queries, setQueries] = useState<{ id: string; name: string }[]>(project.queryId ? [{ id: project.queryId, name: project.queryName }] : []);
  const saved = state.projects.some((x) => x.id === p.id);
  useEffect(() => {
    if (p.pickUpMode === 'query' && saved && p.azureProject) void hive().savedQueries(p.id).then(setQueries).catch(() => undefined);
  }, [p.pickUpMode, saved, p.azureProject]);
  useEffect(() => {
    if (project.repoPath)
      void hive()
        .inspectFolder(project.repoPath)
        .then((i) => {
          setFolderInfo(i);
          // Saved before AutoHive recognised the folder: show what it really is (saving keeps it).
          setP((x) => (x.vcs !== i.vcs && !(i.vcs === 'folder' && x.tfvcManual) ? { ...x, vcs: i.vcs, workMode: i.vcs === 'git' ? x.workMode : 'direct' } : x));
        })
        .catch(() => undefined);
  }, [project.repoPath]);
  const set = <K extends keyof Project>(k: K, v: Project[K]) => setP((x) => ({ ...x, [k]: v }));
  useEffect(() => {
    // A TFVC workspace knows its collection: choose it when none is chosen yet.
    const want = folderInfo?.tfvc?.collection?.replace(/\/+$/, '').split('/').pop()?.toLowerCase();
    if (!want || p.azureCollection) return;
    const hit = collections.find((c) => c.replace(/\/+$/, '').split('/').pop()?.toLowerCase() === want);
    if (hit) set('azureCollection', hit);
  }, [folderInfo, collections]);

  useEffect(() => {
    if (!state.config.azureOrg) return;
    void hive()
      .azureCollections()
      .then((list) => {
        setCollections(list);
        // The cloud has one organisation: pick it. On a server, the developer picks the collection.
        if (!p.azureCollection && list.length === 1 && /dev\.azure\.com/i.test(list[0])) set('azureCollection', list[0]);
      })
      .catch(() => undefined);
  }, [state.config.azureOrg, state.config.azureAuth]);
  useEffect(() => {
    if (p.azureCollection) void hive().azureProjects(p.azureCollection).then(setAzProjects).catch(() => setAzProjects([]));
    else setAzProjects([]);
  }, [p.azureCollection]);
  useEffect(() => {
    if (p.azureCollection && p.azureProject) void hive().azureRepos(p.azureCollection, p.azureProject).then(setRepos).catch(() => setRepos([]));
    else setRepos([]);
  }, [p.azureCollection, p.azureProject]);
  useEffect(() => {
    if (p.profile.needs.length) void hive().checkTools(p.profile.needs).then(setTools);
    else setTools([]);
  }, [p.profile.needs.join()]);

  const chooseRepo = async () => {
    const dir = await hive().chooseFolder('Choose the project folder');
    if (!dir) return;
    await act(async () => {
      const info = await hive().inspectFolder(dir);
      setFolderInfo(info);
      setP((x) => ({
        ...x,
        repoPath: dir,
        vcs: info.vcs,
        workBranch: info.vcs === 'git' ? info.branch : '',
        // TFVC and plain folders are worked on directly; Git starts with its own branch.
        workMode: info.vcs === 'git' ? x.workMode : 'direct',
        profile: info.profile,
        name: x.name || dir.split(/[\\/]/).filter(Boolean).pop() || 'Project'
      }));
    });
  };
  const lines = (k: 'build' | 'test' | 'lint') => (
    <Field label={{ build: 'Build commands', test: 'Test commands', lint: 'Lint commands' }[k]} hint="One per line. Bees may only run these, plus read-only git.">
      <textarea rows={2} value={p.profile[k].join('\n')} onChange={(e) => set('profile', { ...p.profile, [k]: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean) })} style={{ fontFamily: 'Consolas, monospace', fontSize: 13 }} />
    </Field>
  );

  return (
    <aside className="panel col" aria-label={isNew ? 'Add a project' : `Edit ${p.name}`}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
        <h2>{isNew ? 'Add a project' : p.name}</h2>
        {state.projects.length > 0 && (
          <button className="btn small" onClick={onDone} aria-label="Close the editor">
            Close
          </button>
        )}
      </div>
      <Field label="Project folder on this PC" hint="A Git repository, or a TFVC workspace folder such as D:\Projects\Fleet5\Contoso.Fleet.Voyage\DEV_Feature_Office">
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <input className="input grow" value={p.repoPath} readOnly placeholder="D:\Projects\..." />
          <button className="btn" onClick={chooseRepo}>
            Browse…
          </button>
        </div>
      </Field>
      {p.repoPath && (
        <p className="small">
          Found: <b>{folderInfo?.tfvc ? folderInfo.tfvc.how : p.vcs === 'tfvc' && p.tfvcManual ? 'TFVC workspace (set by you)' : VCS_LABEL[p.vcs]}</b>
          {p.profile.kinds.length > 0 && <> · <b>{p.profile.kinds.join(' + ')}</b></>}
          {folderInfo?.branch && <> · on branch <code>{folderInfo.branch}</code></>}
        </p>
      )}
      {p.vcs === 'tfvc' && (
        <div className="notice small">
          🔒 <b>PAL database: read only.</b> It’s the shared admin database. Bees only read from it. If a fix needs a change there, you get the script and an email draft for the DB
          team; nothing is changed or sent.
        </div>
      )}
      {folderInfo?.warning && !(p.tfvcManual && folderInfo.vcs === 'folder') && (
        <div className="card small" style={{ borderColor: 'var(--need)' }}>
          {folderInfo.warning}
        </div>
      )}
      {folderInfo?.vcs === 'folder' && (
        <label className="check" style={{ alignItems: 'flex-start' }}>
          <input type="checkbox" checked={!!p.tfvcManual} onChange={(e) => setP((x) => ({ ...x, tfvcManual: e.target.checked, vcs: e.target.checked ? 'tfvc' : 'folder' }))} />
          <span>
            This is a TFVC workspace
            <span className="small muted" style={{ display: 'block' }}>Sync then runs Visual Studio’s tf.exe (Get Latest) in this folder.</span>
          </span>
        </label>
      )}
      {p.repoPath && (
        <fieldset className="card" style={{ padding: '8px 14px', margin: 0 }}>
          <legend className="small" style={{ fontWeight: 700 }}>Where the bees work</legend>
          <label className="check" style={{ alignItems: 'flex-start' }}>
            <input type="radio" checked={p.workMode === 'direct'} onChange={() => set('workMode', 'direct')} />
            <span>
              <b>Directly in this folder</b>
              <span className="small muted" style={{ display: 'block' }}>
                Changes appear in your folder{p.vcs === 'tfvc' ? ' as pending changes' : p.vcs === 'git' ? ', uncommitted, on your current branch' : ''}. You review, undo what you don't want, then{' '}
                {p.vcs === 'tfvc' ? 'check in and merge as usual' : 'commit yourself'}. One task at a time.
              </span>
            </span>
          </label>
          <label className="check" style={{ alignItems: 'flex-start', opacity: p.vcs === 'git' ? 1 : 0.5 }}>
            <input type="radio" disabled={p.vcs !== 'git'} checked={p.workMode === 'separate'} onChange={() => set('workMode', 'separate')} />
            <span>
              <b>In their own branch</b>
              <span className="small muted" style={{ display: 'block' }}>
                {p.vcs === 'git' ? 'A separate work folder and branch; you get a pull request. Your folder is never touched.' : 'Only for Git repositories.'}
              </span>
            </span>
          </label>
        </fieldset>
      )}
      {tools.some((t) => !t.ok) && (
        <div className="card small" style={{ borderColor: 'var(--need)' }}>
          {tools.filter((t) => !t.ok).map((t) => (
            <p key={t.name}>
              <b className="bad">{t.name} is missing.</b> {t.hint} Bees can still plan and review, but not build or test.
            </p>
          ))}
        </div>
      )}
      <Field label="Name">
        <input value={p.name} onChange={(e) => set('name', e.target.value)} />
      </Field>
      <Field label="Collection" hint={collections.length > 1 ? 'Each project can use a different collection on the same server.' : undefined}>
        <select value={p.azureCollection} onChange={(e) => setP((x) => ({ ...x, azureCollection: e.target.value, azureProject: '', azureRepo: '', azureRepoId: '' }))}>
          <option value="">{state.config.azureOrg ? 'Choose…' : 'Connect Azure DevOps in Settings'}</option>
          {collections.map((c) => (
            <option key={c} value={c}>
              {c.split('/').pop()}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid2" style={{ gap: 12 }}>
        <Field label="Azure DevOps project">
          <select value={p.azureProject} onChange={(e) => setP((x) => ({ ...x, azureProject: e.target.value, azureRepo: '', azureRepoId: '' }))}>
            <option value="">{p.azureCollection ? 'Choose…' : 'Choose a collection first'}</option>
            {azProjects.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </Field>
        {p.vcs === 'git' && <Field label="Azure Repos repository">
          <select
            value={p.azureRepoId}
            onChange={(e) => {
              const r = repos.find((x) => x.id === e.target.value);
              setP((x) => ({ ...x, azureRepoId: r?.id ?? '', azureRepo: r?.name ?? '', defaultBranch: r?.defaultBranch ?? x.defaultBranch }));
            }}
          >
            <option value="">Choose…</option>
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>}
      </div>
      {p.vcs === 'git' && p.workMode === 'direct' && (
        <Field
          label="Working branch"
          hint={`The bees work on this branch in your folder. AutoHive never switches branches: if your folder is on another branch, the task waits and tells you.${
            branches.current ? ` Your folder is on ${branches.current} now.` : ''
          }`}
        >
          <select value={p.workBranch} onChange={(e) => set('workBranch', e.target.value)}>
            <option value="">Any branch (whatever is checked out)</option>
            {[...new Set([p.workBranch, ...branches.local].filter(Boolean))].map((b) => (
              <option key={b} value={b}>
                {b}
                {b === branches.current ? '  (checked out now)' : ''}
              </option>
            ))}
          </select>
        </Field>
      )}
      {p.vcs === 'git' && p.workMode === 'separate' && (
        <Field label="Base branch" hint="The bees start from this branch (its latest version on the server) and their pull request goes back into it. Your own working branch works too: push it first.">
          <select value={p.defaultBranch} onChange={(e) => set('defaultBranch', e.target.value)}>
            <option value="">The repository's default branch</option>
            {[...new Set([p.defaultBranch, ...branches.remote, ...branches.local].filter(Boolean))].map((b) => (
              <option key={b} value={b}>
                {b}
                {branches.remote.includes(b) ? '' : '  (only on this PC: push it first)'}
                {b === branches.current ? '  (checked out now)' : ''}
              </option>
            ))}
          </select>
        </Field>
      )}
      <fieldset className="card" style={{ padding: '8px 14px', margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700 }}>How work reaches the bees</legend>
        {(
          [
            ['manual', 'Only when I send it', 'Use + From Boards or + New cell. Nothing starts on its own.'],
            ['assigned', 'Everything assigned to me', 'New open work items assigned to you are picked up automatically.'],
            ['tag', 'Work items with a tag', 'Open work items carrying the tag below.'],
            ['query', 'A saved query', 'Open work items returned by one of your saved Boards queries.']
          ] as [PickUpMode, string, string][]
        ).map(([m, t, d]) => (
          <label key={m} className="check" style={{ alignItems: 'flex-start', opacity: m === 'manual' || p.azureProject ? 1 : 0.5 }}>
            <input type="radio" disabled={m !== 'manual' && !p.azureProject} checked={p.pickUpMode === m} onChange={() => set('pickUpMode', m)} />
            <span>
              <b>{t}</b>
              <span className="small muted" style={{ display: 'block' }}>{d}</span>
            </span>
          </label>
        ))}
        {p.pickUpMode === 'tag' && (
          <Field label="Tag">
            <input value={p.tag} onChange={(e) => set('tag', e.target.value.trim())} />
          </Field>
        )}
        {p.pickUpMode === 'query' && (
          <Field label="Saved query" hint={saved ? undefined : 'Save the project first, then choose the query.'}>
            <select
              value={p.queryId}
              disabled={!saved}
              onChange={(e) => {
                const q = queries.find((x) => x.id === e.target.value);
                setP((x) => ({ ...x, queryId: q?.id ?? '', queryName: q?.name ?? '' }));
              }}
            >
              <option value="">Choose…</option>
              {queries.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {(p.pickUpMode === 'assigned' || p.pickUpMode === 'tag') && (
          <div className="row" style={{ gap: 4, columnGap: 16 }}>
            {TYPES.map((t) => (
              <label key={t} className="check">
                <input type="checkbox" checked={p.pickUpTypes.includes(t)} onChange={() => set('pickUpTypes', p.pickUpTypes.includes(t) ? p.pickUpTypes.filter((x) => x !== t) : [...p.pickUpTypes, t])} />
                {t}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <DefaultBees value={p.defaultBees ?? []} onChange={(v) => set('defaultBees', v.length ? v : undefined)} />
      {lines('build')}
      {lines('test')}
      {lines('lint')}
      {p.vcs !== 'git' && (
        <Field label="Check-in comment format" hint="For the Check-in comment AutoHive writes when changes are ready. Use {id}, {title}, {summary} and {files}. Empty: #{id} {title}: {summary} ({files}).">
          <input value={p.checkinFormat ?? ''} placeholder="#{id} {title}: {summary} ({files})" onChange={(e) => set('checkinFormat', e.target.value || undefined)} />
        </Field>
      )}
      <Field label="Never touch these folders" hint="Comma separated, e.g. Payments/, Auth/, Migrations/">
        <input value={p.protectedPaths.join(', ')} onChange={(e) => set('protectedPaths', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))} />
      </Field>
      <label className="check" style={{ alignItems: 'flex-start' }}>
        <input type="checkbox" checked={p.syncBeforeTask} onChange={(e) => set('syncBeforeTask', e.target.checked)} />
        <span>
          Sync before each new task
          <span className="small muted" style={{ display: 'block' }}>
            {p.vcs === 'tfvc'
              ? "Runs Get Latest with Visual Studio's tf.exe. If it isn't found, AutoHive uses your folder as it is."
              : p.vcs === 'git'
                ? p.workMode === 'direct'
                  ? 'Pulls your working branch, only when the folder has no uncommitted changes.'
                  : 'Fetches from the server; each task already starts from the newest base branch.'
                : 'No version control: nothing to get.'}
          </span>
        </span>
      </label>
      {(p.vcs !== 'git' || p.workMode === 'direct') && (
        <label className="check" style={{ alignItems: 'flex-start' }}>
          <input type="checkbox" checked={p.planAhead} onChange={(e) => set('planAhead', e.target.checked)} />
          <span>
            Plan ahead while the folder is busy
            <span className="small muted" style={{ display: 'block' }}>
              While one task is changing this folder, the next task's Triage and Planner bees already read the code and make the plan. They change nothing.
              Its coding starts when you mark the open task Done.
            </span>
          </span>
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={p.enabled} onChange={(e) => set('enabled', e.target.checked)} />
        Bees may work on this project
      </label>
      {p.vcs === 'tfvc' && p.tfvcServer && (
        <div className="notice info small">
          <b>TFVC server workspace.</b> Its files are read-only until checked out. AutoHive checks out each file just before a bee edits it, and adds new files as pending adds, so
          everything shows in Visual Studio’s Pending Changes. Nothing is checked in.
        </div>
      )}
      <ConnectedProjects project={p} onChange={(list) => set('connected', list)} />
      {!isNew && <ClaudeInstructions projectId={p.id} />}
      {!isNew && <ProjectRules project={p} onManage={onDone} />}
      {!isNew && <ProjectNotes project={p} />}
      <div className="row">
        <button className="btn primary" disabled={!p.repoPath || !p.name} onClick={async () => (await act(() => hive().saveProject(p), 'Project saved.')) && onDone()}>
          Save project
        </button>
        <button className="btn" onClick={onDone}>
          Cancel
        </button>
        {!isNew && (
          <button className="btn small" onClick={() => (sure ? act(() => hive().removeProject(p.id), 'Project removed.').then((ok) => ok && onDone()) : setSure(true))}>
            {sure ? 'Click again to remove' : 'Remove project'}
          </button>
        )}
      </div>
    </aside>
  );
}

/**
 * The project's CLAUDE.md: Claude Code reads it by itself in every bee run, so it is shown here.
 * Its coding guidance is followed; AutoHive's own rules come first on where files go and permissions.
 */
function ClaudeInstructions({ projectId }: { projectId: string }) {
  const [doc, setDoc] = useState<{ file: string; text: string } | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void hive()
      .projectInstructions(projectId)
      .then(setDoc)
      .catch(() => setDoc(null));
  }, [projectId]);
  if (!doc) return null;
  return (
    <div className="col" style={{ gap: 6 }}>
      <h3 style={{ fontSize: 16 }}>Claude Code also reads these instructions</h3>
      <p className="small muted">
        This project has a <code>{doc.file}</code>. Claude Code reads it by itself in every bee run. The bees follow its coding guidance; where it says where to save files or how
        to ask for permissions, AutoHive's rules come first.
      </p>
      <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? `Hide ${doc.file} ▲` : `Show ${doc.file} ▼`}
      </button>
      {open && <pre className="claude-md">{doc.text}</pre>}
    </div>
  );
}

const HOW_LABEL: Record<ConnectedProject['how'], string> = { api: 'Calls its API', database: 'Shares a database', library: 'Uses it as a library', other: 'Related' };

/**
 * Other projects this one calls. The bees may read them to follow a call into another service, and
 * never change them. Your other AutoHive projects are readable anyway unless Settings says to ask first.
 */
function ConnectedProjects({ project, onChange }: { project: Project; onChange: (list: ConnectedProject[]) => void }) {
  const { state } = useHive();
  const list = project.connected ?? [];
  const others = state.projects.filter((x) => x.id !== project.id && !list.some((c) => c.projectId === x.id));
  const [adding, setAdding] = useState('');
  const [how, setHow] = useState<ConnectedProject['how']>('api');
  const add = async () => {
    if (adding === '__folder') {
      const dir = await hive().chooseFolder('Choose the folder of the other project');
      if (!dir) return;
      const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
      onChange([...list.filter((c) => c.path !== dir), { name, path: dir, how }]);
    } else {
      const o = state.projects.find((x) => x.id === adding);
      if (!o) return;
      onChange([...list, { projectId: o.id, name: o.name, path: o.repoPath, how }]);
    }
    setAdding('');
  };
  return (
    <div className="col" style={{ gap: 8 }}>
      <h3 style={{ fontSize: 16 }}>Connected projects</h3>
      <p className="small muted">
        Other projects this one calls, like an API it posts to. The bees read them to follow the call, and never change them.
        {state.config.askBeforeOtherProject ? ' Other projects are read only after you allow it (Settings).' : ' Your other AutoHive projects can be read anyway; connecting one tells the bees how they fit together.'}
      </p>
      {list.length > 0 && (
        <ul className="conn-list">
          {list.map((c, i) => (
            <li key={c.projectId ?? c.path}>
              <span className="col grow" style={{ gap: 1, minWidth: 0 }}>
                <b>{state.projects.find((x) => x.id === c.projectId)?.name ?? c.name}</b>
                <span className="small muted path">{state.projects.find((x) => x.id === c.projectId)?.repoPath ?? c.path}</span>
              </span>
              <select className="small" value={c.how} onChange={(e) => onChange(list.map((x, j) => (j === i ? { ...x, how: e.target.value as ConnectedProject['how'] } : x)))} aria-label="How they are connected">
                {Object.entries(HOW_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <button className="iconbtn" aria-label={`Remove ${c.name}`} onClick={() => onChange(list.filter((_, j) => j !== i))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Project to connect" style={{ flex: '1 1 220px' }}>
          <option value="">Connect a project…</option>
          {others.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
          <option value="__folder">Another folder on this PC…</option>
        </select>
        <select value={how} onChange={(e) => setHow(e.target.value as ConnectedProject['how'])} aria-label="How" style={{ flex: '0 1 190px' }}>
          {Object.entries(HOW_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className="btn small" disabled={!adding} onClick={() => void add()}>
          Connect
        </button>
      </div>
      <p className="small muted">Changes here are kept when you click Save project.</p>
    </div>
  );
}

/** The rules this project gets, read-only, with a link to manage them. */
function ProjectRules({ project, onManage }: { project: Project; onManage: () => void }) {
  const { state, go } = useHive();
  const list = rulesFor(project, state.config.rules ?? [], undefined, state.config.builtInRules);
  const off = (state.config.rules ?? []).filter((r) => r.offFor?.includes(project.id));
  return (
    <section className="col" style={{ gap: 6 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>Rules for this project</b>
        <button
          className="linkbtn small"
          onClick={() => {
            onManage();
            go('rules', project.id);
          }}
        >
          Manage rules →
        </button>
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {list.map((r) => (
          <li key={r.id}>
            {r.builtIn && <span className="chip outline small">Built-in</span>} {r.text}
          </li>
        ))}
      </ul>
      {off.length > 0 && <span className="small muted">{off.length} more switched off for this project.</span>}
    </section>
  );
}

/** What the bees have learned about this project: shown to every bee, editable here. */
function ProjectNotes({ project }: { project: Project }) {
  const { act } = useHive();
  const [adding, setAdding] = useState('');
  const notes = project.notes ?? [];
  const save = (next: ProjectNote[], ok: string) => act(() => hive().saveProjectNotes(project.id, next), ok);
  return (
    <section className="col" style={{ gap: 6 }}>
      <b>What the bees know about this project</b>
      <span className="small muted">Facts learned in earlier tasks (you approved each one). Every bee reads them before it starts.</span>
      {notes.length === 0 && <span className="small muted">Nothing yet. After a task, AutoHive offers to save what the bees learned.</span>}
      <ul className="notes-list">
        {notes.map((n) => (
          <li key={n.id}>
            <span className="grow" style={{ overflowWrap: 'anywhere' }}>{n.text}</span>
            <button className="iconbtn" aria-label={`Delete the note: ${n.text}`} title="Delete" onClick={() => save(notes.filter((x) => x.id !== n.id), 'Note deleted.')}>
              ×
            </button>
          </li>
        ))}
      </ul>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input className="input grow" placeholder="Add a fact, e.g. SVC logs are in C:\Logs\Contoso.Services.TaskTrack" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button
          className="btn small"
          disabled={!adding.trim()}
          onClick={async () => {
            if (await save([...notes, { id: `n${Date.now().toString(36)}`, text: adding.trim(), at: new Date().toISOString() }], 'Note added.')) setAdding('');
          }}
        >
          Add
        </button>
      </div>
    </section>
  );
}

/** The bees new tasks of this project start with (New cell, From Boards, automatic pick-up). */
function DefaultBees({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { state } = useHive();
  const enabled = [...state.bees].filter((b) => b.enabled && b.id !== 'lead').sort((a, b) => a.order - b.order);
  const presets: [string, string[]][] = [
    ['All the bees', []],
    ['Plan only', ['planner']],
    ['Plan then code', ['planner', 'coder']],
    ['Code then test', ['coder', 'tester']],
    ['Code, test and review', ['coder', 'tester', 'reviewer']]
  ];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const known = presets.find(([, ids]) => same(ids, value));
  const [custom, setCustom] = useState(!known);
  return (
    <Field label="New tasks use" hint="New cell and From Boards start with this (you can change it for each task); automatic pick-up uses it too.">
      <div className="col" style={{ gap: 8 }} data-whatsnew="default-bees">
        <select
          value={custom ? 'custom' : known?.[0] ?? 'custom'}
          onChange={(e) => {
            if (e.target.value === 'custom') {
              setCustom(true);
              return;
            }
            setCustom(false);
            onChange(presets.find(([l]) => l === e.target.value)![1]);
          }}
        >
          {presets.map(([l]) => (
            <option key={l}>{l}</option>
          ))}
          <option value="custom">Choose…</option>
        </select>
        {custom && (
          <div className="bee-ticks" role="group" aria-label="Bees for new tasks">
            {enabled.map((b) => (
              <label key={b.id} className={`check bee-tick${value.includes(b.id) ? ' on' : ''}`}>
                <input type="checkbox" checked={value.includes(b.id)} onChange={() => onChange(value.includes(b.id) ? value.filter((x) => x !== b.id) : [...value, b.id])} />
                {b.name}
              </label>
            ))}
          </div>
        )}
      </div>
    </Field>
  );
}
