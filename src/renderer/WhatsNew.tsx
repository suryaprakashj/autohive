import { useEffect, useState } from 'react';
import { hive, useHive, type Page } from './api';

/** The new things in this version, each with Show me: the page, and the button highlighted. */
const TOUR: { key: string; title: string; page: Page; focus?: string; where: string }[] = [
  { key: 'task-view', title: 'One view for a task: steps, conversation, decision', page: 'inbox', where: 'Inbox or Hive: the steps at the top, one conversation, and your decision pinned at the bottom.' },
  { key: 'short-first', title: 'Short answers first, details folded', page: 'inbox', where: 'A bee’s answer: the short part first, Details under it.' },
  { key: 'sketch', title: 'Bees can show a UI sketch', page: 'inbox', where: 'In a bee’s answer: UI sketch, with Open full size, Open in browser and Save as image.' },
  { key: 'what-changed', title: 'Chat updates the plan: what changed', page: 'inbox', where: 'After a chat reply changes the plan: the Updated badge, What changed, and Use this version.' },
  { key: 'task-menu', title: 'Remove, delete or do it later, at every stage', page: 'hive', where: 'The ⋯ button at the top right of a task. Keys: L (later), Delete.' },
  { key: 'history-select', title: 'Removed tasks, Restore, and delete several at once', page: 'history', where: 'History → Removed; tick tasks to delete or restore them together.' },
  { key: 'next-waiting', title: 'Next waiting (Ctrl+.)', page: 'inbox', where: 'In the decision bar: Next waiting →.' }
];

/** Briefly highlight an element marked data-whatsnew (an outline only when motion is reduced). */
function highlight(key: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-whatsnew="${key}"]`);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.classList.add('wn-flash');
  setTimeout(() => el.classList.remove('wn-flash'), 2200);
  return true;
}

/** Shown once after an upgrade (and again from About): what is new, each with Show me. */
export function WhatsNewCard() {
  const { state, act, go, toast } = useHive();
  const [min, setMin] = useState(false);
  const [want, setWant] = useState<string | null>(null);
  useEffect(() => {
    if (!want) return;
    const t = setTimeout(() => {
      const item = TOUR.find((x) => x.key === want)!;
      if (!highlight(want)) toast(item.where);
      setWant(null);
    }, 450);
    return () => clearTimeout(t);
  }, [want, state]);
  if (state.needsSetup || state.config.whatsNewSeen === state.version) return null;
  const done = () => act(() => hive().saveConfig({ whatsNewSeen: state.version }));
  // Later: hidden until AutoHive starts again (Got it hides it for good; About shows it again).
  if (min) return null;
  return (
    <aside className="wn-card" role="dialog" aria-label={`What’s new in AutoHive ${state.version}`}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
        <b>What’s new in {state.version}</b>
        <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          <button className="linkbtn small" onClick={() => setMin(true)} title="Hide it until AutoHive starts again">
            Later
          </button>
          <button className="iconbtn" onClick={done} aria-label="Close, I have seen it" title="Close">
            ×
          </button>
        </span>
      </div>
      <ul className="wn-list">
        {TOUR.map((t) => (
          <li key={t.key}>
            <span className="grow">{t.title}</span>
            <button
              className="linkbtn small"
              onClick={() => {
                go(t.page, t.focus);
                setWant(t.key);
              }}
            >
              Show me
            </button>
          </li>
        ))}
      </ul>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small muted">All of it: Settings → About.</span>
        <button className="btn small primary" onClick={done}>
          Got it
        </button>
      </div>
    </aside>
  );
}
