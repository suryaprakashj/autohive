import { useEffect, useState } from 'react';
import type { Config, FolderCheck, ToolCheck } from '../../shared/types';
import { hive, useHive } from '../api';
import { bytes, Field, Logo } from '../components';
import { blank, ProjectEditor } from './Projects';

const STEPS = ['Data folder', 'Claude Code', 'Azure DevOps', 'First project'];

export function Setup({ onSkip }: { onSkip: () => void }) {
  const { state } = useHive();
  const [step, setStep] = useState(state.needsSetup ? 1 : 2);
  useEffect(() => {
    // Once the data folder is set, move on to the next step.
    setStep((s) => (state.needsSetup ? 1 : s === 1 ? 2 : s));
  }, [state.needsSetup]);

  return (
    <div className="setup">
      <aside>
        <div className="row" style={{ gap: 12, font: "700 26px/1 'Space Grotesk', sans-serif" }}>
          <Logo size={38} dark />
          AutoHive
        </div>
        <div>
          <h1 style={{ fontSize: 40 }}>Let's set up your hive.</h1>
          <p style={{ marginTop: 12, fontSize: 16, lineHeight: 1.5 }}>Four short steps. Nothing changes in your projects until you approve the bees' first plan.</p>
        </div>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s} className={i + 1 === step ? 'on' : i + 1 < step ? 'done' : ''}>
              <span className="n">{i + 1 < step ? '✓' : i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
        {!state.needsSetup && (
          <button className="btn" style={{ marginTop: 'auto', alignSelf: 'flex-start' }} onClick={onSkip}>
            Skip setup for now
          </button>
        )}
      </aside>
      <main>
        <p className="small" style={{ fontWeight: 700, color: 'var(--amber)' }}>
          Step {step} of 4
        </p>
        {step === 1 && <DataStep />}
        {step === 2 && <ClaudeStep onNext={() => setStep(3)} />}
        {step === 3 && <AzureStep onBack={() => setStep(2)} onNext={() => setStep(4)} />}
        {step === 4 && (
          <>
            <h2 style={{ fontSize: 32 }}>Pick your first project</h2>
            <p className="muted">Choose the project folder on this PC: a Git repository or a TFVC workspace folder. AutoHive looks inside to find how to build and test it.</p>
            <ProjectEditor project={blank()} isNew onDone={() => undefined} />
            <div>
              <button className="btn" onClick={() => setStep(3)}>
                Back
              </button>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function DataStep() {
  const { act } = useHive();
  const [dir, setDir] = useState('');
  const [where, setWhere] = useState<'profile' | 'portable'>('profile');
  const [check, setCheck] = useState<FolderCheck | null>(null);
  useEffect(() => {
    if (dir) void hive().checkFolder(dir).then(setCheck);
    else setCheck(null);
  }, [dir]);
  const reuse = check?.hasHive;
  const blocking = check ? (reuse ? [] : check.problems) : ['Choose a folder.'];

  return (
    <>
      <h2 style={{ fontSize: 32 }}>Where should AutoHive keep its data?</h2>
      <p className="muted">The database, logs, the bees' work folders and daily backups all live in this one folder. A local drive is best, for example D:\AutoHive-Data. You can move it later in Settings.</p>
      <Field label="Folder">
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <input className="input grow" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="D:\AutoHive-Data" />
          <button className="btn" onClick={async () => setDir((await hive().chooseFolder('Choose the AutoHive data folder')) ?? dir)}>
            Browse…
          </button>
        </div>
      </Field>
      {check && (
        <ul className="small col" style={{ listStyle: 'none', padding: 0, margin: 0, gap: 6 }}>
          {reuse && <li className="ok">✓ This folder already has AutoHive data. It will be used as it is.</li>}
          {!check.risky && <li><span className="ok">✓</span> Local folder, not a network or OneDrive folder</li>}
          {check.risky && <li className="bad">⚠ {check.risky}</li>}
          {check.writable && <li><span className="ok">✓</span> You can write here, no admin rights needed</li>}
          {check.freeBytes !== null && <li><span className="ok">✓</span> {bytes(check.freeBytes)} free</li>}
          {!reuse && check.problems.map((p) => <li key={p} className="bad">✕ {p}</li>)}
        </ul>
      )}
      <fieldset className="card" style={{ margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700 }}>Remember this choice in</legend>
        <label className="check">
          <input type="radio" name="where" checked={where === 'profile'} onChange={() => setWhere('profile')} />
          My Windows user profile
        </label>
        <label className="check">
          <input type="radio" name="where" checked={where === 'portable'} onChange={() => setWhere('portable')} />
          A file next to AutoHive.exe, for locked-down PCs
        </label>
      </fieldset>
      <div>
        <button className="btn primary" disabled={blocking.length > 0} onClick={() => act(() => hive().setupDataFolder(dir, where))}>
          Continue
        </button>
      </div>
    </>
  );
}

function ClaudeStep({ onNext }: { onNext: () => void }) {
  const { state, act, toast } = useHive();
  const [tools, setTools] = useState<ToolCheck[] | null>(null);
  const [path, setPath] = useState(state.config.claudePath);
  const [testing, setTesting] = useState(false);
  const check = async () => setTools(await hive().checkTools(['claude', 'git']));
  useEffect(() => void check(), []);
  const claude = tools?.find((t) => t.name === 'claude');

  return (
    <>
      <h2 style={{ fontSize: 32 }}>{claude?.ok ? 'Claude Code found' : 'Looking for Claude Code'}</h2>
      <p className="muted">AutoHive uses the Claude Code already on this PC as the bees' brain, with your current login. It adds no new connection of its own.</p>
      <div className="panel col" style={{ gap: 8 }}>
        {!tools && <span>Checking…</span>}
        {tools?.map((t) => (
          <span key={t.name}>
            <span className={t.ok ? 'ok' : 'bad'}>{t.ok ? '✓' : '✕'}</span> <b>{t.name === 'claude' ? 'Claude Code' : 'Git'}</b> {t.ok ? t.version : t.hint}
          </span>
        ))}
      </div>
      {claude && !claude.ok && (
        <Field label="Claude Code command or full path" hint="Usually found on its own. If not: run where claude in Command Prompt, or look in %APPDATA%\Claude\claude-code">
          <input value={path} onChange={(e) => setPath(e.target.value)} onBlur={() => act(() => hive().saveConfig({ claudePath: path })).then(check)} />
        </Field>
      )}
      <div className="row">
        <button
          className="btn"
          disabled={!claude?.ok || testing}
          onClick={async () => {
            setTesting(true);
            const r = await hive().testClaude();
            setTesting(false);
            toast(r.message, !r.ok);
          }}
        >
          {testing ? 'Testing…' : 'Test a real run (a fraction of a cent)'}
        </button>
        <button className="btn" onClick={() => void check()}>
          Check again
        </button>
        <button className="btn primary" disabled={!tools?.every((t) => t.ok)} onClick={onNext}>
          Continue
        </button>
      </div>
    </>
  );
}

function AzureStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const { state } = useHive();
  const [org, setOrg] = useState(state.config.azureOrg);
  const [auth, setAuth] = useState<Config['azureAuth']>(state.config.azureAuth);
  const [pat, setPat] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(state.config.azureOrg ? { ok: true, message: 'Connected.' } : null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <h2 style={{ fontSize: 32 }}>Connect Azure DevOps</h2>
      <p className="muted">AutoHive reads tagged work items from Azure Boards, opens pull requests in Azure Repos and comments on the work items. The bees themselves never touch Azure DevOps.</p>
      <Field label="Server or organisation address" hint="Connect once. Company server (TFS): https://tfs.company.com/tfs (any collection link works too) · Cloud: https://dev.azure.com/yourorg. Each project picks its collection later.">
        <input
          value={org}
          onChange={(e) => {
            setOrg(e.target.value);
            if (/^https?:\/\//i.test(e.target.value) && !/dev\.azure\.com|visualstudio\.com/i.test(e.target.value)) setAuth('windows');
          }}
          placeholder="https://tfs.company.com/tfs"
        />
      </Field>
      <fieldset className="card" style={{ margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700 }}>Sign in with</legend>
        <label className="check">
          <input type="radio" checked={auth === 'windows'} onChange={() => setAuth('windows')} />
          My Windows login (for a company server, like TFS)
        </label>
        <label className="check">
          <input type="radio" checked={auth === 'git'} onChange={() => setAuth('git')} />
          My existing Git login (the one git uses when you pull)
        </label>
        <label className="check">
          <input type="radio" checked={auth === 'pat'} onChange={() => setAuth('pat')} />
          A personal access token
        </label>
      </fieldset>
      {auth === 'pat' && (
        <Field label="Personal access token" hint="Needs Work Items and Code, read and write. Stored encrypted with your Windows login.">
          <input type="password" value={pat} onChange={(e) => setPat(e.target.value)} autoComplete="off" />
        </Field>
      )}
      {result && <p className={result.ok ? 'ok' : 'bad'}>{result.ok ? '✓ ' : '✕ '}{result.message}</p>}
      <div className="row">
        <button className="btn" onClick={onBack}>
          Back
        </button>
        <button
          className="btn"
          disabled={!org.trim() || busy}
          onClick={async () => {
            setBusy(true);
            setResult(await hive().azureConnect(org.trim(), auth, pat || undefined));
            setBusy(false);
          }}
        >
          {busy ? 'Connecting…' : 'Connect and test'}
        </button>
        <button className="btn primary" disabled={!result?.ok} onClick={onNext}>
          Continue
        </button>
        <button className="btn small" onClick={onNext}>
          Skip: I will add tasks by hand
        </button>
      </div>
    </>
  );
}
