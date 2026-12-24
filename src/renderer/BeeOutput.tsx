import { useEffect, useState } from 'react';
import type { DbRequest, InvestigationCheck, PlanOption } from '../shared/types';
import { parseChecks, parseConfigRequests, parseMockups, parseOptions, parseRequests, withoutBlocks } from '../main/bees';
import { ConfigRequestBox } from './Insights';
import { hive, useHive } from './api';
import { Markdown, Modal } from './components';

const ENV: Record<string, { label: string; who: string; cls: string }> = {
  dev: { label: 'DEV', who: 'You run it', cls: 'env-dev' },
  'uat-info': { label: 'UAT/PROD', who: 'Log, config or URL you can send', cls: 'env-uat' },
  // Older answers: UAT and PROD checks are only logs, config and URLs now (a dedicated team runs those).
  uat: { label: 'UAT/PROD', who: 'Log, config or URL you can send', cls: 'env-uat' },
  prod: { label: 'UAT/PROD', who: 'Log, config or URL you can send', cls: 'env-uat' },
  logs: { label: 'DEV', who: 'Logs', cls: 'env-logs' },
  api: { label: 'API', who: 'You call it', cls: 'env-dev' },
  code: { label: 'CODE', who: 'You look', cls: 'env-logs' }
};
export const envOf = (e: string) => ENV[e] ?? { label: e.toUpperCase(), who: '', cls: 'env-logs' };

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn small"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? 'Copied ✓' : label}
    </button>
  );
}

/** A plan option, read-only, with your choice marked. */
export function OptionView({ o, chosen }: { o: PlanOption; chosen: boolean }) {
  return (
    <div className={`opt view${chosen ? ' rec' : ''}`}>
      <span className="row" style={{ justifyContent: 'space-between' }}>
        <b style={{ fontFamily: 'Space Grotesk', fontSize: 15 }}>{o.name}</b>
        <span className="row" style={{ gap: 6 }}>
          {chosen && <span className="chip on-ok">✓ You chose this</span>}
          {o.recommended && <span className="chip" style={{ background: 'var(--honey)' }}>Recommended</span>}
        </span>
      </span>
      <span className="small">{o.summary}</span>
      {o.pros.map((p) => (
        <span key={p} className="small">
          <b className="ok">+</b> {p}
        </span>
      ))}
      {o.cons.map((c) => (
        <span key={c} className="small">
          <b className="bad">−</b> {c}
        </span>
      ))}
      {(o.risk || o.effort) && (
        <span className="small muted">
          {o.risk && `Risk: ${o.risk}`} {o.effort && `· Effort: ${o.effort}`}
        </span>
      )}
    </div>
  );
}

/** A check from an investigating bee: the query, where it runs, what it proves. With `result`, a box to paste what you got. */
export function CheckCard({
  c,
  result,
  onResult,
  skipped,
  onSkip
}: {
  c: InvestigationCheck;
  result?: string;
  onResult?: (t: string) => void;
  skipped?: boolean;
  onSkip?: (v: boolean) => void;
}) {
  const env = envOf(c.env);
  return (
    <div className={`check-card${skipped ? ' skipped' : ''}`}>
      <div className="check-head">
        <b>
          {c.id}. {c.title}
        </b>
        <span className="row" style={{ gap: 6 }}>
          <span className={`env ${env.cls}`} title={env.who}>
            {env.label}
            {env.who ? ` · ${env.who}` : ''}
          </span>
          {!c.readOnly && <span className="env env-prod">Writes or locks: DEV only</span>}
        </span>
      </div>
      {c.proves && <p className="small">{c.proves}</p>}
      {c.body && (
        <div className="check-body">
          <pre>{c.body}</pre>
          <CopyButton text={c.body} />
        </div>
      )}
      {onResult && (
        <div className="col" style={{ gap: 6 }}>
          <textarea
            className="input"
            rows={3}
            disabled={skipped}
            placeholder={skipped ? 'Skipped' : 'Paste the result, the error, or what you saw. Screenshots go in the box below.'}
            value={result ?? ''}
            onChange={(e) => onResult(e.target.value)}
          />
          {onSkip && (
            <label className="check small">
              <input type="checkbox" checked={!!skipped} onChange={(e) => onSkip(e.target.checked)} />
              Skip: I can’t run this one
            </label>
          )}
        </div>
      )}
    </div>
  );
}

/** A change only the DB team may make: the script, the undo script, and an email draft AutoHive never sends. */
export function DbRequestBox({ r }: { r: DbRequest }) {
  const { act } = useHive();
  const email = `${r.email.body}`;
  return (
    <div className="dbreq">
      <div className="dbreq-head">
        <b>🔒 Needs the DB team (PAL database): {r.title}</b>
        <span className="small muted">AutoHive changes nothing in PAL and sends nothing. You decide who gets it.</span>
      </div>
      {r.why && <p className="small">{r.why}</p>}
      {r.script && (
        <div className="check-body">
          <div className="small muted">Script for the DB team to review</div>
          <pre>{r.script}</pre>
          <CopyButton text={r.script} />
        </div>
      )}
      {r.rollback && (
        <div className="check-body">
          <div className="small muted">To undo it</div>
          <pre>{r.rollback}</pre>
          <CopyButton text={r.rollback} />
        </div>
      )}
      {(r.email.subject || r.email.body) && (
        <div className="check-body">
          <div className="small muted">Email draft (To is left empty)</div>
          <pre>
            <b>Subject:</b> {r.email.subject}
            {'\n\n'}
            {email}
          </pre>
          <div className="row" style={{ gap: 6 }}>
            <CopyButton text={`${r.email.subject}\n\n${email}`} label="Copy email" />
            <button className="btn small" onClick={() => act(() => hive().openMailDraft(r.email.subject, email))}>
              Open in Outlook
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The short answer and the "## Details" part (shown folded, like a Claude chat answer). */
export function splitDetails(text: string): { short: string; details: string } {
  const m = /^#{1,3}\s*Details\s*:?\s*$/im.exec(text);
  if (!m) return { short: text, details: '' };
  return { short: text.slice(0, m.index).trim(), details: text.slice(m.index + m[0].length).trim() };
}

/** A plan option you can pick (the latest plan, while it waits for you). */
export function OptionCard({ o, on, onPick }: { o: PlanOption; on: boolean; onPick: () => void }) {
  return (
    <button className={`opt${on ? ' rec' : ''}`} onClick={onPick} aria-pressed={on}>
      <span className="row" style={{ justifyContent: 'space-between' }}>
        <b style={{ fontFamily: 'Space Grotesk', fontSize: 16 }}>{o.name}</b>
        <span className="row" style={{ gap: 6 }}>
          {on && <span className="chip on-ok">✓ Building this</span>}
          {o.recommended && <span className="chip" style={{ background: 'var(--honey)' }}>Recommended</span>}
        </span>
      </span>
      <span className="small">{o.summary}</span>
      {o.pros.map((p) => (
        <span key={p} className="small">
          <b className="ok">+</b> {p}
        </span>
      ))}
      {o.cons.map((c) => (
        <span key={c} className="small">
          <b className="bad">−</b> {c}
        </span>
      ))}
      <span className="small muted">
        Risk: {o.risk || '?'} · Effort: {o.effort || '?'}
        {o.score !== null ? ` · Score ${o.score}/5` : ''}
      </span>
    </button>
  );
}

/** Where a sketch comes from: the task and the bee's run that wrote it. */
export interface SketchFrom {
  cellId: string;
  runId: string;
}

/** A bee's UI sketch: shown sandboxed with no internet; it never goes into the project. */
export function MockupCard({ name, index, from }: { name: string; index: number; from?: SketchFrom }) {
  const { act, toast } = useHive();
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const [big, setBig] = useState(false);
  useEffect(() => {
    if (!from) return;
    void hive()
      .mockupUrl(from.cellId, from.runId, index)
      .then(setUrl)
      .catch(() => setErr('This sketch is no longer there.'));
  }, [from?.cellId, from?.runId, index]);
  const frame = (cls: string) => <iframe className={cls} sandbox="allow-scripts" src={url} title={`UI sketch: ${name}`} referrerPolicy="no-referrer" />;
  return (
    <figure className="sketch" aria-label={`UI sketch: ${name}`} data-whatsnew="sketch">
      <div className="sketch-head">
        <span className="chip light">UI sketch</span>
        <b className="grow">{name}</b>
        {from && url && (
          <span className="row" style={{ gap: 6 }}>
            <button className="btn small" onClick={() => setBig(true)}>
              Open full size
            </button>
            <button className="btn small" onClick={() => act(() => hive().openMockup(from.cellId, from.runId, index))}>
              Open in browser
            </button>
            <button
              className="btn small"
              onClick={async () => {
                try {
                  const f = await hive().saveMockupImage(from.cellId, from.runId, index);
                  if (f) toast(`Saved: ${f}`);
                } catch (e) {
                  toast((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
                }
              }}
            >
              Save as image
            </button>
          </span>
        )}
      </div>
      {url ? frame('sketch-frame') : <p className="small muted sketch-empty">{err || (from ? 'Loading the sketch…' : 'Open the task to see this sketch.')}</p>}
      <figcaption className="small muted">A sketch to agree on the look. It works offline and never goes into your project.</figcaption>
      {big && (
        <Modal title={`UI sketch: ${name}`} onClose={() => setBig(false)} wide>
          {frame('sketch-frame big')}
        </Modal>
      )}
    </figure>
  );
}

/**
 * A bee's answer: the short answer first, "Details" folded, and its options, checks, sketches and DB
 * team requests shown as cards. `chosen` marks the option you picked; with `pick`, the options can be
 * picked (the latest plan).
 */
export function BeeOutput({
  text,
  chosen,
  hideChecks,
  sketch,
  pick,
  fold = true
}: {
  text: string;
  chosen?: string | null;
  hideChecks?: boolean;
  sketch?: SketchFrom;
  pick?: { value: string | null; onPick: (name: string) => void };
  fold?: boolean;
}) {
  const options = parseOptions(text);
  const checks = hideChecks ? [] : parseChecks(text);
  const requests = parseRequests(text);
  const configs = parseConfigRequests(text);
  const mockups = parseMockups(text);
  const rest = withoutBlocks(text);
  const { short, details } = fold ? splitDetails(rest) : { short: rest, details: '' };
  const isChosen = (o: PlanOption) => !!chosen && chosen.startsWith(o.name);
  return (
    <div className="col" style={{ gap: 12 }}>
      {short && <Markdown text={short} />}
      {mockups.map((m, i) => (
        <MockupCard key={`${m.name}${i}`} name={m.name} index={i} from={sketch} />
      ))}
      {options.length > 0 && (
        <div className="options">
          {options.map((o) =>
            pick ? <OptionCard key={o.name} o={o} on={o.name === pick.value} onPick={() => pick.onPick(o.name)} /> : <OptionView key={o.name} o={o} chosen={isChosen(o)} />
          )}
        </div>
      )}
      {details && (
        <details className="ans-details" data-whatsnew="short-first">
          <summary>Details</summary>
          <div className="ans-details-body">
            <Markdown text={details} />
          </div>
        </details>
      )}
      {checks.length > 0 && (
        <div className="col" style={{ gap: 8 }}>
          {checks.map((c) => (
            <CheckCard key={c.id} c={c} />
          ))}
        </div>
      )}
      {requests.map((r, i) => (
        <DbRequestBox key={i} r={r} />
      ))}
      {configs.map((r, i) => (
        <ConfigRequestBox key={`c${i}`} r={r} />
      ))}
    </div>
  );
}
