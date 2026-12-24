import { useState } from 'react';
import { hive } from './api';

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Before a rule is saved, a quick Claude model suggests a clear wording. You see what you typed and
 * the suggestion side by side, edit the suggestion if you like, and choose which one to save.
 */
export function useWording() {
  const [busy, setBusy] = useState(false);
  const [offer, setOffer] = useState<{ typed: string; suggested: string; note: string } | null>(null);
  /** Ask for a wording. Returns true when there is something to compare (otherwise save as typed). */
  const ask = async (typed: string, always = false): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await hive().improveRule(typed);
      if (!r.ok) {
        setOffer({ typed, suggested: typed, note: r.note });
        return true;
      }
      if (same(r.text, typed) && !always) return false;
      setOffer({ typed, suggested: r.text, note: same(r.text, typed) ? 'Your wording is already clear.' : '' });
      return true;
    } catch (e) {
      setOffer({ typed, suggested: typed, note: `Claude could not suggest a wording (${(e as Error).message}). Your words are kept.` });
      return true;
    } finally {
      setBusy(false);
    }
  };
  return { busy, offer, setOffer, ask, clear: () => setOffer(null) };
}

export function WordingCompare({
  typed,
  suggested,
  note,
  onSuggested,
  onSave,
  onBack
}: {
  typed: string;
  suggested: string;
  note: string;
  onSuggested: (t: string) => void;
  onSave: (text: string) => void;
  onBack: () => void;
}) {
  const failed = !!note && same(typed, suggested);
  return (
    <div className="col wording" style={{ gap: 12 }}>
      {note && <div className={`notice${failed ? ' warn' : ''}`}>{note}</div>}
      <div className="wording-grid">
        <div className="col" style={{ gap: 6 }}>
          <span className="small muted">What you typed</span>
          <div className="wording-typed">{typed}</div>
        </div>
        <div className="col" style={{ gap: 6 }}>
          <span className="small muted">Suggested wording (you can edit it)</span>
          <textarea className="input" rows={Math.min(10, Math.max(4, Math.ceil(suggested.length / 52) + 1))} value={suggested} onChange={(e) => onSuggested(e.target.value)} aria-label="Suggested wording" />
        </div>
      </div>
      <div className="row">
        <button className="btn primary" disabled={!suggested.trim()} onClick={() => onSave(suggested.trim())}>
          {failed ? 'Save' : 'Save suggested'}
        </button>
        {!failed && (
          <button className="btn" onClick={() => onSave(typed.trim())}>
            Keep mine
          </button>
        )}
        <button className="btn" onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}
