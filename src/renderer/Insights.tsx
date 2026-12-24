import { useEffect, useState } from 'react';
import type { Cell, ConfigCompare, ConfigRequest, LogScan } from '../shared/types';
import { hive, useHive } from './api';
import { Modal } from './components';

const ENVS = ['QA', 'UAT', 'Pre-prod', 'PROD', 'Other'];

/**
 * What AutoHive found in the attached files, on this PC and without Claude: the errors in a log,
 * and how a config from another environment differs from DEV.
 */
export function AttachmentInsights({ cell }: { cell: Cell }) {
  const { act } = useHive();
  const [log, setLog] = useState<string | null>(null);
  const [cfg, setCfg] = useState(false);
  const logs = (cell.attachments ?? []).filter((a) => a.errors);
  const configs = (cell.attachments ?? []).filter((a) => a.env);
  if (!logs.length && !configs.length) return null;
  const open = !['merged', 'handed', 'cancelled'].includes(cell.status);
  return (
    <div className="insights" aria-label="What AutoHive found in the attached files">
      {logs.map((a) => (
        <div key={a.file} className="insight" data-whatsnew="log-errors">
          <span className="chip light">Log</span>
          <span className="grow small">
            <b>{a.name}</b> · {a.errors!.summary}
          </span>
          {a.errors!.count > 0 && (
            <button className="btn small" onClick={() => setLog(a.file)}>
              Show errors
            </button>
          )}
        </div>
      ))}
      {configs.map((a) => (
        <div key={a.file} className="insight" data-whatsnew="config-compare">
          <span className="chip light">Config</span>
          <span className="grow small">
            <b>{a.name}</b>
            {' · from '}
            <select
              className="env-pick"
              value={a.env}
              disabled={!open}
              aria-label={`Which environment ${a.name} is from`}
              onChange={(e) => act(() => hive().setAttachmentEnv(cell.id, a.file, e.target.value), `${a.name} is from ${e.target.value}.`)}
            >
              {ENVS.map((e) => (
                <option key={e}>{e}</option>
              ))}
            </select>
            {a.config ? ` · ${a.config.summary}` : ''}
          </span>
          {a.config?.against && (
            <button className="btn small" onClick={() => setCfg(true)}>
              Show differences
            </button>
          )}
        </div>
      ))}
      {log && <LogErrorsModal cell={cell} file={log} onClose={() => setLog(null)} />}
      {cfg && <ConfigModal cell={cell} onClose={() => setCfg(false)} />}
    </div>
  );
}

function LogErrorsModal({ cell, file, onClose }: { cell: Cell; file: string; onClose: () => void }) {
  const { act } = useHive();
  const [scan, setScan] = useState<LogScan | null>(null);
  const [err, setErr] = useState('');
  const name = cell.attachments?.find((a) => a.file === file)?.name ?? file;
  useEffect(() => {
    void hive().logErrors(cell.id, file).then(setScan).catch((e) => setErr((e as Error).message));
  }, [cell.id, file]);
  return (
    <Modal title={`Errors in ${name}`} onClose={onClose} wide>
      {err && <p className="bad">{err}</p>}
      {!scan && !err && <p className="muted">Reading the log…</p>}
      {scan && (
        <>
          <p className="small muted">
            {scan.lines.toLocaleString()} lines read on this PC (Claude was not used). {scan.summary}.{cell.logTime ? ` Errors near ${cell.logTime} come first.` : ''} The bees read this list first and open the full log only if needed.
          </p>
          <div className="col" style={{ gap: 12 }}>
            {scan.groups.map((g, i) => (
              <section key={i} className="err-group">
                <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <b>
                    {g.type}
                    {g.place ? <span className="muted"> in {g.place}</span> : null}
                  </b>
                  <span className="row" style={{ gap: 6 }}>
                    {g.near && <span className="chip level-medium">Near {cell.logTime}</span>}
                    <span className="chip light">
                      {g.count} time{g.count === 1 ? '' : 's'}
                    </span>
                  </span>
                </div>
                <span className="small muted">
                  {g.first ? `First at ${g.first}` : ''}
                  {g.last && g.last !== g.first ? `, last at ${g.last}` : ''}
                  {g.first ? ' · ' : ''}line {g.line.toLocaleString()}
                </span>
                <pre className="err-sample">{g.sample}</pre>
                <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => act(() => hive().openAttachmentAt(cell.id, file, g.line))}>
                  Open the log at line {g.line.toLocaleString()}
                </button>
              </section>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

function ConfigModal({ cell, onClose }: { cell: Cell; onClose: () => void }) {
  const [list, setList] = useState<ConfigCompare[] | null>(null);
  const [err, setErr] = useState('');
  const [show, setShow] = useState<'all' | 'changed'>('all');
  useEffect(() => {
    void hive().configCompare(cell.id).then(setList).catch((e) => setErr((e as Error).message));
  }, [cell.id, cell.updatedAt]);
  const val = (v: string | null, secret: boolean, kind: string) => (v === null ? <span className="muted">not set</span> : secret && kind === 'changed' ? <span className="muted">different (hidden)</span> : v === '(hidden)' ? <span className="muted">hidden</span> : <code>{v}</code>);
  return (
    <Modal title="Config differences" onClose={onClose} wide>
      <p className="small muted">Compared on this PC (Claude was not used). Passwords, keys and connection string credentials are hidden here and from the bees: they show only as different or the same.</p>
      {err && <p className="bad">{err}</p>}
      {!list && !err && <p className="muted">Comparing…</p>}
      {list && (
        <>
          <div className="seg2" role="radiogroup" aria-label="Show" style={{ maxWidth: 340 }}>
            <button role="radio" aria-checked={show === 'all'} className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>
              Every difference
            </button>
            <button role="radio" aria-checked={show === 'changed'} className={show === 'changed' ? 'on' : ''} onClick={() => setShow('changed')}>
              Changed values only
            </button>
          </div>
          {list.map((c, i) => {
            const rows = c.rows.filter((r) => show === 'all' || r.kind === 'changed');
            return (
              <section key={i} className="col" style={{ gap: 6 }}>
                <h3 className="cfg-head">
                  {c.a} <span className="muted">compared with</span> {c.b}
                </h3>
                <span className="small muted">
                  {c.fileA} · {c.fileB}
                  {c.partial ? ' · the attached file only changes some settings, so settings it leaves out are not listed' : ''}
                </span>
                {rows.length ? (
                  <div className="table-scroll">
                    <table className="list cfg">
                      <thead>
                        <tr>
                          <th>Setting</th>
                          <th>{c.a}</th>
                          <th>{c.b}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr key={r.key}>
                            <td>
                              {r.key}
                              {r.kind !== 'changed' && <span className="chip light" style={{ marginLeft: 6 }}>{r.kind === 'extra' ? `only in ${c.a}` : `only in ${c.b}`}</span>}
                            </td>
                            <td>{val(r.a, r.secret, r.kind)}</td>
                            <td>{val(r.b, r.secret, r.kind)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="small">No differences{show === 'changed' ? ' in values' : ''}.</p>
                )}
              </section>
            );
          })}
        </>
      )}
    </Modal>
  );
}

/** A config change only the team that runs that environment can make: shown, never sent or applied. */
export function ConfigRequestBox({ r }: { r: ConfigRequest }) {
  const { act, toast } = useHive();
  const copy = async (t: string) => {
    await hive().copyRich(`<pre>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`, t);
    toast('Copied.');
  };
  return (
    <div className="dbreq">
      <div className="dbreq-head">
        <b>
          Needs the team that runs {r.environment || 'that environment'}: {r.title}
        </b>
        <span className="small muted">A config change. AutoHive changes nothing there and sends nothing. You decide who gets it.</span>
      </div>
      {r.why && <p className="small">{r.why}</p>}
      <div className="check-body">
        <div className="small muted">The change</div>
        <pre>
          {`Setting:   ${r.setting}\nNow:       ${r.current}\nSuggested: ${r.suggested}`}
          {r.undo ? `\nTo undo:   ${r.undo}` : ''}
        </pre>
      </div>
      {(r.email.subject || r.email.body) && (
        <div className="check-body">
          <div className="small muted">Email draft (To is left empty)</div>
          <pre>
            <b>Subject:</b> {r.email.subject}
            {'\n\n'}
            {r.email.body}
          </pre>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn small" onClick={() => copy(`${r.email.subject}\n\n${r.email.body}`)}>
              Copy email
            </button>
            <button className="btn small" onClick={() => act(() => hive().openMailDraft(r.email.subject || r.title, r.email.body))}>
              Open in Outlook
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
