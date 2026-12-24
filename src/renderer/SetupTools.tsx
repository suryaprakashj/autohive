import { useState } from 'react';
import type { ImportChoice, ImportChoices, SetupPreview, SetupTestItem } from '../shared/types';
import { hive, useHive } from './api';
import { Modal } from './components';
import type { Spell } from './typing';

/** Settings → Data and storage: back up your setup to one file, or restore / import one. */
export function BackupSetup() {
  const { act, toast } = useHive();
  const [preview, setPreview] = useState<SetupPreview | null>(null);
  return (
    <section className="card col" id="s-backup" data-whatsnew="backup">
      <h2>Back up and share your setup</h2>
      <p className="small muted">
        One file with your bees, rules (yours and your changes to the built-in ones), templates, My words and settings. Use it before an upgrade, on a new PC, or to give a colleague your tuned bees and rules. Never in it: your token or any password, project folders, tasks, history or logs.
      </p>
      <div className="row">
        <button className="btn primary" onClick={() => act(async () => {
          const f = await hive().exportSetup();
          if (f) toast(`Saved: ${f}`);
        })}>
          Back up my setup…
        </button>
        <button className="btn" onClick={() => act(async () => {
          const p = await hive().previewImport();
          if (p) setPreview(p);
        })}>
          Restore or import…
        </button>
      </div>
      <span className="small muted">AutoHive also backs up your setup by itself before an upgrade changes your data (the last 3 are kept in the data folder, setup-backups).</span>
      {preview && <ImportModal p={preview} onClose={() => setPreview(null)} />}
    </section>
  );
}

function Choice({ label, value, onChange, count, replaceOnly }: { label: string; value: string; onChange: (v: ImportChoice) => void; count: string; replaceOnly?: boolean }) {
  const opts: [ImportChoice, string][] = replaceOnly ? [['replace', 'Use these'], ['skip', 'Skip']] : [['replace', 'Replace mine'], ['add', 'Add alongside'], ['skip', 'Skip']];
  return (
    <div className="import-row">
      <span className="col" style={{ gap: 1, minWidth: 0 }}>
        <b>{label}</b>
        <span className="small muted">{count}</span>
      </span>
      <div className="seg2" role="radiogroup" aria-label={label}>
        {opts.map(([v, l]) => (
          <button key={v} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

function ImportModal({ p, onClose }: { p: SetupPreview; onClose: () => void }) {
  const { act, toast } = useHive();
  const [c, setC] = useState<ImportChoices>({ bees: p.bees.length ? 'add' : 'skip', rules: p.rules.length || p.builtIn.length ? 'add' : 'skip', templates: p.templates.length ? 'add' : 'skip', settings: 'skip' });
  const same = (xs: { exists: boolean }[]) => xs.filter((x) => x.exists).length;
  const name = p.file.split(/[\\/]/).pop();
  const missing = [...new Set(p.rules.flatMap((r) => r.missingProjects))];
  return (
    <Modal title="Restore or import a setup" onClose={onClose}>
      <p className="small muted">
        {name} · made {new Date(p.madeAt).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} with AutoHive {p.version}. Choose what to bring in.
      </p>
      <div className="col" style={{ gap: 10 }}>
        {p.bees.length > 0 && (
          <Choice label="Bees" value={c.bees} onChange={(v) => setC({ ...c, bees: v })} count={`${p.bees.length}: ${p.bees.map((b) => b.name).join(', ')}${same(p.bees) ? ` · ${same(p.bees)} you have already` : ''}`} />
        )}
        {(p.rules.length > 0 || p.builtIn.length > 0) && (
          <Choice label="Rules" value={c.rules} onChange={(v) => setC({ ...c, rules: v })} count={`${p.rules.length} of your own${p.builtIn.length ? `, ${p.builtIn.length} change${p.builtIn.length === 1 ? '' : 's'} to built-in rules` : ''}`} />
        )}
        {p.templates.length > 0 && (
          <Choice label="Templates" value={c.templates} onChange={(v) => setC({ ...c, templates: v })} count={p.templates.map((t) => t.name).join(', ')} />
        )}
        {p.settings.length > 0 && (
          <Choice label="Settings" value={c.settings} onChange={(v) => setC({ ...c, settings: v === 'add' ? 'replace' : v })} count={p.settings.join(', ')} replaceOnly />
        )}
        {p.words > 0 && <span className="small muted">My words: {p.words} (always added; they only help the spell checker).</span>}
      </div>
      {p.builtIn.length > 0 && c.rules !== 'skip' && (
        <div className="notice warn" role="note">
          <b>This file changes built-in rules.</b> Read them before you import:
          <ul className="about-list small" style={{ marginTop: 6 }}>
            {p.builtIn.map((b) => (
              <li key={b.id}>
                <b>{b.change === 'deleted' ? 'Deletes' : b.change === 'edited' ? 'Rewords' : 'Switches off for some projects'}:</b> {b.text}
              </li>
            ))}
          </ul>
          <span className="small">What AutoHive enforces in its own code stays, whatever the file says: it never checks in, never sends mail, and other projects stay read only.</span>
        </div>
      )}
      {missing.length > 0 && c.rules !== 'skip' && (
        <p className="small muted">
          Rules for {missing.join(', ')}: {missing.length === 1 ? 'that project is' : 'those projects are'} not on this PC yet. The rules join {missing.length === 1 ? 'it' : 'them'} when you add a project with that name.
        </p>
      )}
      <div className="row">
        <button className="btn primary" disabled={c.bees === 'skip' && c.rules === 'skip' && c.templates === 'skip' && c.settings === 'skip' && !p.words} onClick={async () => {
          let said = '';
          if (await act(async () => void (said = await hive().importSetup(p.file, c)))) {
            onClose();
            toast(said);
          }
        }}>
          Import
        </button>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

const TESTS: { key: string; label: string }[] = [
  { key: 'claude', label: 'Claude carries on a conversation' },
  { key: 'rewind', label: 'Taking a conversation back (Edit and resend, Redo)' },
  { key: 'tf', label: "Visual Studio's tf.exe" },
  { key: 'notify', label: 'Windows notification' },
  { key: 'spell', label: 'Spell checker' },
  { key: 'editor', label: 'Open at a line (Visual Studio, VS Code)' },
  { key: 'git', label: 'Git' },
  { key: 'azure', label: 'Azure DevOps' },
  { key: 'disk', label: 'Free space' }
];

/** The spell checker, tried here in the window (it is Windows' own, through the app). */
function spellTest(): SetupTestItem {
  const spell = (window as unknown as { hiveSpell?: Spell }).hiveSpell;
  const label = 'Spell checker';
  if (!spell) return { key: 'spell', label, ok: false, detail: 'Not available in this window.' };
  const wrong = spell.misspelled('chnge');
  const sugg = spell.suggestions('chnge');
  if (wrong && sugg.some((s) => s.toLowerCase() === 'change')) return { key: 'spell', label, ok: true, detail: '“chnge” is underlined and corrected to “change”: autocorrect works.' };
  if (wrong) return { key: 'spell', label, ok: null, detail: `It underlines “chnge”, but suggests ${sugg.length ? sugg.slice(0, 3).join(', ') : 'nothing'}: autocorrect may not fix every typo.` };
  return { key: 'spell', label, ok: false, detail: 'No English dictionary was found: add English in Windows Settings → Time & language → Language, then restart AutoHive.' };
}

/** Settings → Health check → Test my setup: tries on this PC what could not be tried when AutoHive was built. */
export function TestMySetup() {
  const { state, act } = useHive();
  const saved = state.config.setupTest;
  const [items, setItems] = useState<SetupTestItem[]>(saved?.items ?? []);
  const [busy, setBusy] = useState<string | null>(null);
  const runAll = async () => {
    const out: SetupTestItem[] = [];
    setItems([]);
    for (const t of TESTS) {
      setBusy(t.key);
      let r: SetupTestItem;
      try {
        r = t.key === 'spell' ? spellTest() : await hive().testSetup(t.key);
      } catch (e) {
        r = { key: t.key, label: t.label, ok: false, detail: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') };
      }
      out.push(r);
      setItems([...out]);
    }
    setBusy(null);
    await act(() => hive().saveSetupTest(out));
  };
  const answer = (key: string, yes: boolean) => {
    const next = items.map((i) => (i.key === key ? { ...i, ok: yes, ask: undefined, detail: yes ? i.detail.replace(/ A test .*$/, '') + ' You saw it: it works.' : i.detail + ' You did not see it.' + (key === 'notify' ? ' Check Windows Settings → System → Notifications → AutoHive, and Focus assist.' : ' The file opens, but not at the line: Visual Studio sometimes ignores the line when it is busy.') } : i));
    setItems(next);
    void act(() => hive().saveSetupTest(next));
  };
  return (
    <section className="card col" id="s-test" data-whatsnew="test-setup">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="col" style={{ gap: 2 }}>
          <h2>Test my setup</h2>
          <span className="small muted">
            Tries, on this PC, what AutoHive's builders could not: Claude carrying on a conversation (two tiny Haiku turns, a cent or two), tf.exe, a notification, the spell checker and opening a file at a line. Nothing is changed on the server.
            {saved && !busy ? ` Last run ${new Date(saved.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.` : ''}
          </span>
        </div>
        <button className="btn primary" disabled={!!busy} onClick={runAll}>
          {busy ? 'Testing…' : saved ? 'Test again' : 'Test my setup'}
        </button>
      </div>
      {(items.length > 0 || busy) && (
        <ul className="health">
          {TESTS.map((t) => {
            const i = items.find((x) => x.key === t.key);
            if (!i && busy !== t.key) return null;
            return (
              <li key={t.key}>
                <span className="hs" style={{ background: !i ? 'var(--honey)' : i.ok === true ? 'var(--ok)' : i.ok === false ? 'var(--danger-solid)' : 'var(--wait)' }} aria-label={!i ? 'Testing' : i.ok === true ? 'OK' : i.ok === false ? 'Problem' : 'See note'}>
                  {!i ? '…' : i.ok === true ? '✓' : i.ok === false ? '!' : '–'}
                </span>
                <span className="col" style={{ gap: 4, minWidth: 0 }}>
                  <b className="small">{i?.label ?? t.label}</b>
                  <span className="small muted" style={{ overflowWrap: 'anywhere' }}>{i ? i.detail : 'Testing…'}</span>
                  {i?.ask && (
                    <span className="row" style={{ gap: 6 }}>
                      <span className="small">{i.ask}</span>
                      <button className="btn small" onClick={() => answer(i.key, true)}>
                        Yes
                      </button>
                      <button className="btn small" onClick={() => answer(i.key, false)}>
                        No
                      </button>
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
