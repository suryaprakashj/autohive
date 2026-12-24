import { useEffect, useState } from 'react';
import type { CleanupOptions, HealthItem, Config, FolderCheck, Mode, MoveProgress, StorageItem, ToolCheck } from '../../shared/types';
import { builtInRules } from '../../shared/types';
import { hive, useHive } from '../api';
import { getAppearance, onAppearance, setAppearance, THEMES, type ThemeMode } from '../theme';
import SWATCHES from '../theme-swatches.json';
import { bytes, Field, Modal } from '../components';
import { About } from '../About';
import { BackupSetup, TestMySetup } from '../SetupTools';

const MODES: [Mode, string, string][] = [
  ['manual', 'Manual', 'Bees stop after every step and wait for you. Best for your first weeks.'],
  ['semi', 'Semi-auto', 'Bees run on their own and stop only at the gates you tick below.'],
  ['full', 'Full auto', 'Bees go from work item to pull request. You see finished work or problems.']
];

type SettingsSection = 'general' | 'bees' | 'conn' | 'data' | 'health' | 'about';

const SECTIONS: { id: SettingsSection; label: string; sub: string }[] = [
  { id: 'bees', label: 'Bees and limits', sub: 'Auto Mode, usage, hours' },
  { id: 'conn', label: 'Connections', sub: 'Claude Code, Azure DevOps, Git' },
  { id: 'health', label: 'Health check', sub: 'Everything AutoHive needs' },
  { id: 'data', label: 'Data and storage', sub: 'Data folder, clean-up, backup' },
  { id: 'general', label: 'General', sub: 'Notifications, typing, look' },
  { id: 'about', label: 'About', sub: 'Version, what’s new' }
];

/** What "Find a setting" knows: words to match, the section, and the part of the page to jump to. */
const FINDABLE: { words: string; label: string; sec: SettingsSection; el?: string }[] = [
  { words: 'auto mode manual semi full gate approve ask', label: 'Auto Mode', sec: 'bees', el: 's-auto' },
  { words: 'limit usage cost usd money per task daily', label: 'Usage limits', sec: 'bees', el: 's-auto' },
  { words: 'cells per day bees at once parallel', label: 'Cells per day, bees at once', sec: 'bees', el: 's-auto' },
  { words: 'working hours night office time', label: 'Working hours', sec: 'bees', el: 's-auto' },
  { words: 'boards check poll minutes', label: 'Check Azure Boards every…', sec: 'bees', el: 's-auto' },
  { words: 'emergency stop pause', label: 'Emergency stop', sec: 'bees', el: 's-auto' },
  { words: 'other projects connected read ask before', label: 'Other projects', sec: 'bees', el: 's-other' },
  { words: 'claude code command path login sign in test', label: 'Claude Code', sec: 'conn' },
  { words: 'azure devops tfs server token pat sign in organisation collection', label: 'Azure DevOps', sec: 'conn' },
  { words: 'git command path install', label: 'Git', sec: 'conn', el: 's-git' },
  { words: 'health check problem tf.exe disk', label: 'Health check', sec: 'health' },
  { words: 'data folder move backup', label: 'Data folder', sec: 'data', el: 's-data' },
  { words: 'storage clean up delete logs space', label: 'Storage and clean-up', sec: 'data' },
  { words: 'backup back up restore import export share setup colleague new pc', label: 'Back up and share your setup', sec: 'data', el: 's-backup' },
  { words: 'test my setup tf notification spell editor resume conversation', label: 'Test my setup', sec: 'health', el: 's-test' },
  { words: 'notifications windows morning summary', label: 'Notifications', sec: 'general', el: 's-notify' },
  { words: 'spelling spell autocorrect typing dictionary words', label: 'Typing (spelling)', sec: 'general', el: 's-typing' },
  { words: 'theme dark light appearance colour color look sky honey', label: 'Appearance (theme)', sec: 'general', el: 's-look' },
  { words: 'about version what new developed shortcuts keyboard', label: 'About, shortcuts', sec: 'about' }
];

function firstSection(focus: string | null): SettingsSection {
  if (focus && SECTIONS.some((x) => x.id === focus)) return focus as SettingsSection;
  try {
    const last = localStorage.getItem('autohive.settingsSection');
    if (last && SECTIONS.some((x) => x.id === last)) return last as SettingsSection;
  } catch {
    /* first time */
  }
  return 'bees';
}

/** The Settings menu: Find a setting, then the sections (tabs across the top on a narrow window). */
function SettingsNav({ sec, onPick, problems }: { sec: SettingsSection; onPick: (s: SettingsSection, el?: string) => void; problems: number }) {
  const [q, setQ] = useState('');
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? FINDABLE.filter((f) => words.every((w) => (f.words + ' ' + f.label.toLowerCase()).includes(w))).slice(0, 6) : [];
  return (
    <nav className="s-nav" aria-label="Settings sections">
      <div className="s-find">
        <input
          className="input"
          type="search"
          placeholder="Find a setting"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) {
              onPick(hits[0].sec, hits[0].el);
              setQ('');
            }
          }}
          aria-label="Find a setting"
        />
        {words.length > 0 && (
          <div className="s-hits" role="listbox">
            {hits.length ? (
              hits.map((h) => (
                <button
                  key={h.label}
                  role="option"
                  aria-selected={false}
                  onClick={() => {
                    onPick(h.sec, h.el);
                    setQ('');
                  }}
                >
                  {h.label}
                  <small>{SECTIONS.find((x) => x.id === h.sec)?.label}</small>
                </button>
              ))
            ) : (
              <span className="small muted" style={{ padding: '6px 10px' }}>
                Nothing matches “{q.trim()}”.
              </span>
            )}
          </div>
        )}
      </div>
      {SECTIONS.map((x) => (
        <button key={x.id} className={x.id === sec ? 'on' : ''} aria-current={x.id === sec ? 'page' : undefined} onClick={() => onPick(x.id)}>
          <span>
            {x.label}
            <small>{x.id === 'health' && problems ? `${problems} problem${problems === 1 ? '' : 's'}` : x.sub}</small>
          </span>
          {x.id === 'health' && problems > 0 && <span className="s-dot" aria-label={`${problems} problem${problems === 1 ? '' : 's'}`} />}
        </button>
      ))}
    </nav>
  );
}

/** Spelling help in every text box. */
function Typing() {
  const { state, act } = useHive();
  const t = state.config.typing ?? { underline: true, autocorrect: true, words: [] };
  const save = (patch: Partial<typeof t>, ok?: string) => act(() => hive().saveConfig({ typing: { ...t, ...patch } }), ok);
  return (
    <section className="card col" id="s-typing">
      <h2>Typing</h2>
      <label className="check">
        <input type="checkbox" checked={t.underline} onChange={(e) => save({ underline: e.target.checked })} />
        Underline spelling mistakes (right-click a word for suggestions)
      </label>
      <label className="check">
        <input type="checkbox" checked={t.autocorrect} onChange={(e) => save({ autocorrect: e.target.checked })} />
        Autocorrect as I type <span className="small muted">&nbsp;(“chnge” → “change”; Ctrl+Z straight after puts your word back)</span>
      </label>
      <span className="small muted">Never changes code-like words (GetNotificationUser, CO_Users, MAOPX), words with digits, dots or slashes, or text in `backticks`.</span>
      <div className="col" style={{ gap: 6 }}>
        <b>My words</b>
        <span className="small muted">Words you added to the dictionary (right-click → Add to dictionary). AutoHive never corrects these.</span>
        {t.words.length ? (
          <div className="mywords">
            {t.words.map((w) => (
              <button key={w} className="chip outline" onClick={() => save({ words: t.words.filter((x) => x !== w) }, `“${w}” removed.`)} aria-label={`Remove ${w}`}>
                {w} ×
              </button>
            ))}
          </div>
        ) : (
          <span className="small muted">None yet.</span>
        )}
      </div>
    </section>
  );
}

export function SettingsPage() {
  const { state, act, go, focusCell } = useHive();
  const cfg = state.config;
  const save = (c: Partial<Config> & { azurePat?: string }) => act(() => hive().saveConfig(c));
  const [moving, setMoving] = useState(false);
  const [stopSure, setStopSure] = useState(false);
  const [sec, setSec] = useState<SettingsSection>(() => firstSection(focusCell));
  useEffect(() => {
    // Opened from the logo or the version: the About section.
    if (focusCell && SECTIONS.some((x) => x.id === focusCell)) setSec(focusCell as SettingsSection);
  }, [focusCell]);
  const pick = (x: SettingsSection, el?: string) => {
    setSec(x);
    try {
      localStorage.setItem('autohive.settingsSection', x);
    } catch {
      /* not kept: fine */
    }
    if (el) setTimeout(() => document.getElementById(el)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  return (
    <>
      <div className="head">
        <div>
          <h1>Settings</h1>
          <p>Where AutoHive keeps its data, how much the bees may do on their own, and what it is connected to.</p>
        </div>
      </div>

      <div className="s-layout">
        <SettingsNav sec={sec} onPick={pick} problems={state.healthProblems ?? 0} />
        <div className="s-body">
          {sec === 'general' && (
            <>
          <section className="card col" id="s-notify">
            <h2>Notifications</h2>
            <label className="check">
              <input type="checkbox" checked={cfg.notify !== false} onChange={(e) => save({ notify: e.target.checked })} />
              Show a Windows notification when a task needs me (a question, checks to run, a plan or root cause to decide, honey to review)
            </label>
            <span className="small muted">Click a notification to open that task in the Inbox. Windows Focus Assist can hide them.</span>
            <label className="check">
              <input type="checkbox" checked={cfg.morningSummary !== false} onChange={(e) => save({ morningSummary: e.target.checked })} />
              Morning summary: one notification when I start work, with what happened since I last looked (Semi-auto and Full auto)
            </label>
          </section>
              <Typing />
              <Appearance />
            </>
          )}
          {sec === 'bees' && (
            <>
          <section className="card col" id="s-auto">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2>Auto Mode</h2>
              <button className="btn danger" onClick={() => (stopSure ? act(() => hive().emergencyStop(), 'Every bee stopped. The hive is paused.').then(() => setStopSure(false)) : setStopSure(true))}>
                {stopSure ? 'Click again to stop every bee now' : 'Emergency stop'}
              </button>
            </div>
            <div className="seg" role="radiogroup" aria-label="Mode">
              {MODES.map(([m, name, text]) => (
                <button key={m} role="radio" aria-checked={cfg.mode === m} className={cfg.mode === m ? 'on' : ''} onClick={() => save({ mode: m })}>
                  <b style={{ fontFamily: 'Space Grotesk', fontSize: 17 }}>{name}</b>
                  <span className="small">{text}</span>
                </button>
              ))}
            </div>
            <div className="grid2">
              <fieldset className="panel" style={{ margin: 0 }}>
                <legend className="small" style={{ fontWeight: 700 }}>Stop and ask me before…</legend>
                <label className="check">
                  <input type="checkbox" disabled={cfg.mode !== 'semi'} checked={cfg.mode === 'manual' || (cfg.mode === 'semi' && cfg.gates.plan)} onChange={(e) => save({ gates: { ...cfg.gates, plan: e.target.checked } })} />
                  Coding starts (approve the plan)
                </label>
                <label className="check">
                  <input type="checkbox" disabled={cfg.mode !== 'semi'} checked={cfg.mode === 'manual' || (cfg.mode === 'semi' && cfg.gates.push)} onChange={(e) => save({ gates: { ...cfg.gates, push: e.target.checked } })} />
                  The branch is pushed to Azure Repos
                </label>
                <label className="check">
                  <input type="checkbox" disabled checked />
                  Merging (always yours: AutoHive never merges)
                </label>
                <p className="small muted">{cfg.mode === 'manual' ? 'Manual mode stops at every step.' : cfg.mode === 'full' ? 'Full auto skips these gates. You still review every pull request.' : 'Untick a gate to let the bees carry on without asking.'}</p>
              </fieldset>
              <fieldset className="panel" style={{ margin: 0 }}>
                <legend className="small" style={{ fontWeight: 700 }}>Always on, in every mode</legend>
                <ul className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
                  {builtInRules(cfg.builtInRules).map((r) => (
                    <li key={r.id}>{r.text.length > 140 ? r.text.slice(0, 137).replace(/\s+\S*$/, '') + '…' : r.text}</li>
                  ))}
                  <li>Bees only run the project's build and test commands</li>
                  <li>Stop and ask after the try limit; every step is written to the log</li>
                </ul>
                <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => go('rules')}>
                  Edit built-in rules on the Rules page →
                </button>
              </fieldset>
            </div>
            <div className="grid4">
              <NumberField label="New cells per day" value={cfg.maxPerDay} min={1} max={100} onSave={(v) => save({ maxPerDay: v })} />
              <NumberField label="Bees at once" value={cfg.maxParallel} min={1} max={6} onSave={(v) => save({ maxParallel: v })} />
              <NumberField label="Check Azure Boards every (minutes)" value={cfg.pollMinutes} min={1} max={120} onSave={(v) => save({ pollMinutes: v })} />
              <Field label="Daily usage limit (USD)" hint="Empty: no limit.">
                <input
                  type="number"
                  min={0}
                  step={1}
                  defaultValue={cfg.maxCostPerDayUsd ?? ''}
                  onBlur={(e) => save({ maxCostPerDayUsd: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })}
                />
              </Field>
              <Field label="Usage limit per task (USD)" hint="A task stops and asks when it gets there, even in the middle of a step. Empty: no limit.">
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  defaultValue={cfg.maxCostPerTaskUsd ?? ''}
                  onBlur={(e) => save({ maxCostPerTaskUsd: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })}
                />
              </Field>
              <Field label="Working hours">
                <select value={cfg.hours} onChange={(e) => save({ hours: e.target.value as Config['hours'] })}>
                  <option value="any">Any time</option>
                  <option value="night">Only 9 PM to 7 AM</option>
                  <option value="office">Only office hours (Mon–Fri, 9 to 6)</option>
                </select>
              </Field>
            </div>
          </section>
          <section className="card col" id="s-other">
            <h2>Other projects</h2>
            <p className="small muted">
              When a bug crosses into another service (an API this project calls), the bees read that project's code. They never change it. Projects you connect in Projects → Edit can
              always be read.
            </p>
            <label className="check">
              <input type="checkbox" checked={!!cfg.askBeforeOtherProject} onChange={(e) => save({ askBeforeOtherProject: e.target.checked })} />
              Ask before a bee reads another project, even one of my AutoHive projects
            </label>
            <span className="small muted">
              {cfg.askBeforeOtherProject
                ? 'A bee asks first (in the Inbox and as a notification): Allow for this task, Always allow, or Deny.'
                : 'Your other AutoHive projects can be read without asking. For a folder that is not one of your projects, a bee asks first.'}
            </span>
          </section>
            </>
          )}
          {sec === 'conn' && <Connections />}
          {sec === 'data' && (
            <>
          <section className="card col" id="s-data">
            <h2>Data folder</h2>
            <div className="panel row" style={{ justifyContent: 'space-between' }}>
              <div className="col" style={{ gap: 4 }}>
                <code style={{ fontSize: 17, fontWeight: 600, color: 'var(--ink)', wordBreak: 'break-all' }}>{state.settings.dataDir}</code>
                <span className="small muted">{bytes(state.dataDirSize)} · database, logs, bee outputs, work folders and daily backups</span>
              </div>
              <div className="row">
                <button className="btn primary" onClick={() => setMoving(true)}>
                  Change folder…
                </button>
                <button className="btn" onClick={() => act(() => hive().openPath(state.settings.dataDir!))}>
                  Open folder
                </button>
              </div>
            </div>
            <label className="row small" style={{ fontWeight: 600 }}>
              Remember where the data folder is in
              <select className="input" value={state.settings.rememberIn} onChange={(e) => act(() => hive().setRememberIn(e.target.value as 'profile' | 'portable'))}>
                <option value="profile">My Windows user profile</option>
                <option value="portable">A file next to AutoHive.exe (portable)</option>
              </select>
            </label>
          </section>
              <Storage />
              <BackupSetup />
            </>
          )}
          {sec === 'health' && (
            <>
              <Health />
              <TestMySetup />
            </>
          )}
          {sec === 'about' && <About />}
        </div>
      </div>
      {moving && <MoveDialog onClose={() => setMoving(false)} />}
    </>
  );
}

function NumberField({ label, value, min, max, onSave }: { label: string; value: number; min: number; max: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return (
    <Field label={label}>
      <input type="number" min={min} max={max} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => onSave(Math.max(min, Math.min(max, Number(v) || min)))} />
    </Field>
  );
}

function Connections() {
  const { state, act, toast } = useHive();
  const cfg = state.config;
  const [claudePath, setClaudePath] = useState(cfg.claudePath);
  const [gitPath, setGitPath] = useState(cfg.gitPath ?? '');
  const [tools, setTools] = useState<ToolCheck[]>([]);
  const [org, setOrg] = useState(cfg.azureOrg);
  const [auth, setAuth] = useState(cfg.azureAuth);
  const [pat, setPat] = useState('');
  const [busy, setBusy] = useState('');
  const check = async () => setTools(await hive().checkTools());
  useEffect(() => void check(), []);

  return (
    <section className="card col">
      <h2>Connections</h2>
      <div className="col" style={{ gap: 6 }}>
        <b>Tools on this PC</b>
        {tools.map((t) => (
          <p key={t.name} className="small">
            <span className={t.ok ? 'ok' : 'bad'}>{t.ok ? '✓' : '✕'}</span> <b>{t.name}</b> {t.ok ? t.version : t.hint}
          </p>
        ))}
      </div>
      <div className="grid2" style={{ alignItems: 'end' }}>
        <Field label="Claude Code command" hint="Leave empty to use the Claude Code from your Claude desktop app (the newest version, found automatically) or the claude command. The bees use your current Claude login.">
          <input value={claudePath} placeholder="claude" onChange={(e) => setClaudePath(e.target.value)} onBlur={() => claudePath !== cfg.claudePath && act(() => hive().saveConfig({ claudePath }), 'Saved.')} />
        </Field>
        <div className="row">
          <button className="btn" onClick={() => void check()}>
            Check tools again
          </button>
          <button
            className="btn"
            disabled={busy === 'claude'}
            onClick={async () => {
              setBusy('claude');
              const r = await hive().testClaude();
              setBusy('');
              toast(r.message, !r.ok);
            }}
          >
            {busy === 'claude' ? 'Testing…' : 'Test a real Claude run'}
          </button>
        </div>
      </div>
      <div className="col" style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
        <b>Azure DevOps</b>
        <div className="grid2">
          <Field label="Server or organisation address" hint="Connect once. Company server (TFS): https://tfs.company.com/tfs · Cloud: https://dev.azure.com/yourorg. Each project picks its collection.">
            <input value={org} onChange={(e) => setOrg(e.target.value)} />
          </Field>
          <Field label="Sign in with">
            <select value={auth} onChange={(e) => setAuth(e.target.value as Config['azureAuth'])}>
              <option value="windows">My Windows login (company server, TFS)</option>
              <option value="git">My existing Git login</option>
              <option value="pat">A personal access token</option>
            </select>
          </Field>
        </div>
        {auth === 'pat' && (
          <Field label="Personal access token" hint={cfg.azurePatEnc ? 'A token is saved, encrypted with your Windows login. Paste a new one to replace it.' : 'Needs Work Items (read and write) and Code (read and write). Stored encrypted with your Windows login.'}>
            <input type="password" value={pat} onChange={(e) => setPat(e.target.value)} autoComplete="off" />
          </Field>
        )}
        <div>
          <button
            className="btn primary"
            disabled={!org.trim() || busy === 'azure'}
            onClick={async () => {
              setBusy('azure');
              const r = await hive().azureConnect(org.trim(), auth, pat || undefined);
              setBusy('');
              setPat('');
              toast(r.message, !r.ok);
            }}
          >
            {busy === 'azure' ? 'Connecting…' : 'Connect and test'}
          </button>
        </div>
        <span className="small muted">Optional: only needed for work items (Fetch, pick-up from Boards, Send as comment) and pull requests. Without it, type your tasks yourself.</span>
      </div>
      <div className="col" id="s-git" style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
        <b>Git</b>
        <span className="small">
          {state.git.ok ? (
            <>
              <span className="ok">✓</span> {state.git.version}
              {state.git.path !== 'git' ? ` · ${state.git.path}` : ' (from the PATH)'}
            </>
          ) : (
            <>
              <span className="bad">✕</span> Not found. AutoHive uses Git privately to record your folder before the bees work.{' '}
              <button className="linkbtn small" onClick={() => void hive().openExternal('https://git-scm.com/download/win')}>
                Install Git for Windows
              </button>
            </>
          )}
        </span>
        <div className="grid2">
          <Field label="Git command (optional)" hint="Leave empty: AutoHive finds Git on the PATH or where Git for Windows installs (also without admin rights). Set it for a portable Git, e.g. D:\PortableGit\cmd\git.exe.">
            <input value={gitPath} onChange={(e) => setGitPath(e.target.value)} placeholder="git" />
          </Field>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <button
              className="btn"
              onClick={() =>
                act(async () => {
                  if (gitPath !== (cfg.gitPath ?? '')) await hive().saveConfig({ gitPath: gitPath.trim() });
                  const g = await hive().checkGit();
                  if (!g.ok) throw new Error('Git was not found there. Check the path, or install Git for Windows.');
                }, 'Git found.')
              }
            >
              Save and check
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function MoveDialog({ onClose }: { onClose: () => void }) {
  const { state, act } = useHive();
  const [to, setTo] = useState('');
  const [check, setCheck] = useState<FolderCheck | null>(null);
  const [mode, setMode] = useState<'move' | 'use' | 'fresh'>('move');
  const [keepOld, setKeepOld] = useState(true);
  const [progress, setProgress] = useState<MoveProgress | null>(null);
  const running = progress && !['done', 'failed'].includes(progress.step);
  useEffect(() => hive().onMoveProgress(setProgress), []);
  useEffect(() => {
    if (to) void hive().checkFolder(to, mode === 'use').then(setCheck);
  }, [to, mode]);
  const problems = check?.problems ?? [];

  return (
    <Modal title="Move the data folder" onClose={() => !running && onClose()}>
      <p className="muted">From <code>{state.settings.dataDir}</code></p>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input className="input grow" value={to} readOnly placeholder="Choose the new folder" />
        <button className="btn" disabled={!!running} onClick={async () => setTo((await hive().chooseFolder('Choose the new data folder')) ?? to)}>
          Browse…
        </button>
      </div>
      {check && (
        <div className="small col" style={{ gap: 4 }}>
          {check.freeBytes !== null && <span>{bytes(check.freeBytes)} free</span>}
          {check.risky && <span className="bad">{check.risky}</span>}
          {problems.map((p) => (
            <span key={p} className="bad">{p}</span>
          ))}
        </div>
      )}
      <div role="radiogroup" className="col" style={{ gap: 6 }}>
        {(
          [
            ['move', 'Move my data there', 'Copies everything, checks every file, moves the work folders, then switches. Recommended.'],
            ['use', 'Use the data already there', 'For a folder you copied yourself, or a second setup.'],
            ['fresh', 'Start fresh there', 'Your old data stays where it is.']
          ] as const
        ).map(([m, t, d]) => (
          <label key={m} className="check" style={{ alignItems: 'flex-start', padding: '8px 10px', borderRadius: 10, background: mode === m ? 'var(--accent-soft)' : undefined }}>
            <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
            <span>
              <b>{t}</b>
              <span className="small muted" style={{ display: 'block' }}>{d}</span>
            </span>
          </label>
        ))}
      </div>
      {mode === 'move' && (
        <label className="check">
          <input type="checkbox" checked={keepOld} onChange={(e) => setKeepOld(e.target.checked)} />
          Keep the old folder as a backup
        </label>
      )}
      {progress && (
        <div className="col" style={{ gap: 6 }}>
          <div className="progress">
            <span style={{ width: `${progress.step === 'done' ? 100 : progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
          </div>
          <span className={`small ${progress.step === 'failed' ? 'bad' : ''}`}>{progress.message}</span>
        </div>
      )}
      <p className="small muted">The hive pauses while this runs. If any step fails, AutoHive stays on the old folder and nothing is lost.</p>
      <div className="row">
        {progress?.step === 'done' ? (
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <button className="btn primary" disabled={!to || problems.length > 0 || !!running} onClick={() => act(() => hive().moveDataFolder(to, mode, keepOld))}>
            {mode === 'move' ? 'Move data now' : mode === 'use' ? 'Switch to that folder' : 'Start fresh there'}
          </button>
        )}
        <button className="btn" disabled={!!running} onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

function Storage() {
  const { act, toast } = useHive();
  const [items, setItems] = useState<StorageItem[] | null>(null);
  const [o, setO] = useState<CleanupOptions>({ finishedOlderThanDays: 30, removeFromHistory: false, logs: true, keepBackups: 7, leftoverWorktrees: true, snapshots: true, compact: true });
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => hive().storageReport().then(setItems).catch(() => setItems([]));
  useEffect(() => void load(), []);
  useEffect(() => setSure(false), [o]);
  const total = (items ?? []).reduce((s, i) => s + i.bytes, 0);
  const set = <K extends keyof CleanupOptions>(k: K, v: CleanupOptions[K]) => setO((x) => ({ ...x, [k]: v }));

  const run = async () => {
    if (!sure) return setSure(true);
    setBusy(true);
    let freed = 0;
    let removed = 0;
    await act(async () => {
      const r = await hive().cleanup(o);
      freed = r.freedBytes;
      removed = r.removedTasks;
    });
    setBusy(false);
    setSure(false);
    toast(`Freed ${bytes(freed)}${removed ? `, removed ${removed} finished task${removed === 1 ? '' : 's'}` : ''}.`);
    await load();
  };

  return (
    <section className="card col">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>Storage and clean-up</h2>
        <span className="muted small">{items ? `${bytes(total)} in the data folder` : 'Measuring…'}</span>
      </div>
      {items && (
        <table className="list">
          <thead>
            <tr>
              <th style={{ width: '30%' }}>What</th>
              <th style={{ width: '46%' }}>What it is</th>
              <th style={{ width: '10%' }}>Items</th>
              <th style={{ width: '14%' }}>Size</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.key}>
                <td><b>{i.label}</b></td>
                <td className="muted">{i.detail}</td>
                <td>{i.count}</td>
                <td>{bytes(i.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="panel col" style={{ gap: 4 }}>
        <b style={{ marginBottom: 4 }}>Clean up</b>
        <label className="check">
          <input type="checkbox" checked={o.finishedOlderThanDays !== null} onChange={(e) => set('finishedOlderThanDays', e.target.checked ? 30 : null)} />
          Files of finished tasks older than
          <select className="input" style={{ minHeight: 32, padding: '2px 8px' }} value={o.finishedOlderThanDays ?? 30} disabled={o.finishedOlderThanDays === null} onChange={(e) => set('finishedOlderThanDays', Number(e.target.value))}>
            <option value={0}>any age</option>
            <option value={7}>7 days</option>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
          </select>
        </label>
        <label className="check" style={{ marginLeft: 26, opacity: o.finishedOlderThanDays === null ? 0.5 : 1 }}>
          <input type="checkbox" disabled={o.finishedOlderThanDays === null} checked={o.removeFromHistory} onChange={(e) => set('removeFromHistory', e.target.checked)} />
          Also remove those tasks from History
        </label>
        <label className="check">
          <input type="checkbox" checked={o.logs} onChange={(e) => set('logs', e.target.checked)} />
          Bee run logs of all finished tasks
        </label>
        <label className="check">
          <input type="checkbox" checked={o.keepBackups !== null} onChange={(e) => set('keepBackups', e.target.checked ? 7 : null)} />
          Keep only the last
          <select className="input" style={{ minHeight: 32, padding: '2px 8px' }} value={o.keepBackups ?? 7} disabled={o.keepBackups === null} onChange={(e) => set('keepBackups', Number(e.target.value))}>
            <option value={1}>1</option>
            <option value={3}>3</option>
            <option value={7}>7</option>
          </select>
          daily backups
        </label>
        <label className="check">
          <input type="checkbox" checked={o.leftoverWorktrees} onChange={(e) => set('leftoverWorktrees', e.target.checked)} />
          Leftover work folders that no open task uses
        </label>
        <label className="check">
          <input type="checkbox" checked={o.snapshots} onChange={(e) => set('snapshots', e.target.checked)} />
          Folder snapshots of projects with no open task (made again when needed)
        </label>
        <label className="check">
          <input type="checkbox" checked={o.compact} onChange={(e) => set('compact', e.target.checked)} />
          Compact the database
        </label>
        <p className="small muted" style={{ marginTop: 4 }}>Open tasks and your project folders are never touched. Finished tasks stay in History unless you tick that option.</p>
        <div>
          <button className="btn primary" disabled={busy} onClick={run}>
            {busy ? 'Cleaning…' : sure ? 'Click again to clean up' : 'Clean up now'}
          </button>
        </div>
      </div>
    </section>
  );
}

/** Colour theme and light or dark. Kept on this PC; applies at once. */
function Appearance() {
  const [a, setA] = useState(getAppearance());
  const [open, setOpen] = useState(false);
  useEffect(() => onAppearance(setA), []);
  const dark = a.mode === 'dark' || (a.mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const themeName = THEMES.find((t) => t.id === a.theme)?.name ?? a.theme;
  const modeName = { light: 'Light', dark: 'Dark', system: 'Match Windows' }[a.mode];
  if (!open)
    return (
      <section className="card col" id="s-look">
        <h2 style={{ fontSize: 18 }}>Appearance</h2>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span>
            <b>Look:</b> {themeName} · {modeName} <span className="small muted">&nbsp;Colours only; the layout stays the same.</span>
          </span>
          <button className="btn small" onClick={() => setOpen(true)} aria-expanded={false}>
            Change
          </button>
        </div>
      </section>
    );
  return (
    <section className="card col" id="s-look">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ fontSize: 18 }}>Appearance</h2>
        <button className="btn small" onClick={() => setOpen(false)} aria-expanded>
          Done
        </button>
      </div>
      <div className="seg2" role="radiogroup" aria-label="Light or dark" style={{ maxWidth: 520 }}>
        {(
          [
            ['light', 'Light'],
            ['dark', 'Dark'],
            ['system', 'Match Windows']
          ] as [ThemeMode, string][]
        ).map(([m, l]) => (
          <button key={m} role="radio" aria-checked={a.mode === m} className={a.mode === m ? 'on' : ''} onClick={() => setAppearance({ mode: m })}>
            {l}
          </button>
        ))}
      </div>
      <div className="swatches" role="radiogroup" aria-label="Colour theme">
        {THEMES.map((t) => {
          const sw = (SWATCHES as Record<string, { light: string[]; dark: string[] }>)[t.id][dark ? 'dark' : 'light'];
          return (
            <button key={t.id} role="radio" aria-checked={a.theme === t.id} className={`swatch${a.theme === t.id ? ' on' : ''}`} onClick={() => setAppearance({ theme: t.id })}>
              <span className="sw" aria-hidden="true">
                {sw.map((c, i) => (
                  <span key={i} style={{ background: c }} />
                ))}
              </span>
              <b>{t.name}</b>
              <span className="small muted">{t.feel}</span>
            </button>
          );
        })}
      </div>
      <span className="small muted">Colours only: the layout stays the same. Green, orange and red keep their meaning in every theme. Ctrl+B hides or shows the sidebar.</span>
    </section>
  );
}

/** Everything the bees need, checked in one go. */
function Health() {
  const [items, setItems] = useState<HealthItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (full: boolean) => {
    setBusy(true);
    try {
      setItems(await hive().healthCheck(full));
    } catch (e) {
      setItems([{ key: 'err', label: 'Health check', ok: false, detail: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void run(false), []);
  const bad = items?.filter((i) => i.ok === false).length ?? 0;
  return (
    <section className="card col">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="col" style={{ gap: 2 }}>
          <h2>Health check</h2>
          <span className="small muted">{items ? (bad ? `${bad} problem${bad === 1 ? '' : 's'} found.` : 'Everything the bees need is in place.') : 'Checking…'} The quick checks also run before every task.</span>
        </div>
        <div className="row">
          <button className="btn" disabled={busy} onClick={() => run(false)}>
            {busy ? 'Checking…' : 'Check again'}
          </button>
          <button className="btn" disabled={busy} onClick={() => run(true)} title="Also asks Claude Code one word (a tiny cost), and tests Git and Azure DevOps sign-in">
            Full check
          </button>
        </div>
      </div>
      {items && (
        <ul className="health">
          {items.map((i) => (
            <li key={i.key}>
              <span className="hs" style={{ background: i.ok === true ? 'var(--ok)' : i.ok === false ? 'var(--danger-solid)' : 'var(--wait)' }} aria-label={i.ok === true ? 'OK' : i.ok === false ? 'Problem' : 'Not checked'}>
                {i.ok === true ? '✓' : i.ok === false ? '!' : '–'}
              </span>
              <span className="col" style={{ gap: 2 }}>
                <b className="small">{i.label}</b>
                <span className="small muted" style={{ overflowWrap: 'anywhere' }}>{i.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
