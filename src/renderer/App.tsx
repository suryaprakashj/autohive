import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ACTIVE, HiveCtx, hive, NEEDS_YOU, Page, useHiveState } from './api';
import { nextWaiting } from './TaskView';
import { loadAppearance, setAppearance } from './theme';
import { installAutocorrect, type Spell } from './typing';
import { Icon, Logo, Toasts } from './components';
import { WhatsNewCard } from './WhatsNew';
import { BeesPage } from './pages/Bees';
import { HistoryPage } from './pages/History';
import { HivePage } from './pages/Hive';
import { InboxPage } from './pages/Inbox';
import { ProjectsPage } from './pages/Projects';
import { RulesPage } from './pages/Rules';
import { SettingsPage } from './pages/Settings';
import { Setup } from './pages/Setup';

const NAV: { id: Page; label: string }[] = [
  { id: 'hive', label: 'Hive' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'bees', label: 'Bees' },
  { id: 'rules', label: 'Rules' },
  { id: 'projects', label: 'Projects' },
  { id: 'history', label: 'History' },
  { id: 'settings', label: 'Settings' }
];

export function App() {
  const { state, toasts, refresh, act, toast, dismiss } = useHiveState();
  const [page, setPage] = useState<Page>('hive');
  const [focusCell, setFocusCell] = useState<string | null>(null);
  const [skipSetup, setSkipSetup] = useState(false);
  const [collapsed, setCollapsed] = useState(loadAppearance().sidebar === 'collapsed');
  const toggleSide = () =>
    setCollapsed((c) => {
      setAppearance({ sidebar: c ? 'open' : 'collapsed' });
      return !c;
    });
  // Icons only: the sidebar is hidden, or the window is narrow.
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 980px)').matches);
  useEffect(() => {
    const m = window.matchMedia('(max-width: 980px)');
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  const iconsOnly = collapsed || narrow;
  const [tip, setTip] = useState<{ text: string; sub?: string; top: number; left: number } | null>(null);
  const tipFor = (text: string, sub?: string) =>
    iconsOnly
      ? {
          onMouseEnter: (e: React.MouseEvent<HTMLElement>) => showTip(e.currentTarget, text, sub),
          onFocus: (e: React.FocusEvent<HTMLElement>) => showTip(e.currentTarget, text, sub),
          onMouseLeave: () => setTip(null),
          onBlur: () => setTip(null)
        }
      : {};
  const showTip = (el: HTMLElement, text: string, sub?: string) => {
    const r = el.getBoundingClientRect();
    setTip({ text, sub, top: r.top + r.height / 2, left: r.right + 12 });
  };
  useEffect(() => setTip(null), [iconsOnly]);
  const goRef = useRef<(p: Page, id?: string) => void>(() => undefined);
  const stateRef = useRef<typeof state>(null);
  // Spelling: the latest settings, read by the autocorrect while you type.
  const typingRef = useRef({ underline: true, autocorrect: true, words: [] as string[] });
  const t = state?.config?.typing;
  if (t) typingRef.current = t;
  useEffect(() => {
    document.documentElement.classList.toggle('no-spell-underline', t ? !t.underline : false);
  }, [t?.underline]);
  useEffect(
    () =>
      installAutocorrect({
        spell: (window as unknown as { hiveSpell?: Spell }).hiveSpell,
        enabled: () => typingRef.current,
        neverAgain: (word) => {
          const cur = typingRef.current;
          if (!cur.words.includes(word)) void hive().saveConfig({ typing: { ...cur, words: [...cur.words, word] } });
        }
      }),
    []
  );
  useEffect(() => {
    // Keyboard shortcuts. Never while typing in a text box (Ctrl+Enter and Esc are handled there).
    const k = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const key = e.key.toLowerCase();
      if (key === 'enter' && t?.tagName === 'TEXTAREA' && !e.defaultPrevented) {
        // Ctrl+Enter sends: the first main button after this box, in the same part of the screen.
        let box: HTMLElement | null = t.parentElement;
        for (let i = 0; box && i < 5; i++, box = box.parentElement) {
          const btn = [...box.querySelectorAll<HTMLButtonElement>('button.btn.primary')].find(
            (b) => !b.disabled && !!(t.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
          );
          if (btn) {
            e.preventDefault();
            btn.click();
            break;
          }
        }
        return;
      }
      if (key === 'b') {
        // As before 0.8: Ctrl+B works everywhere (it does nothing else in a text box).
        e.preventDefault();
        toggleSide();
      } else if (key === 'n' && !typing) {
        e.preventDefault();
        goRef.current('hive', 'new');
      } else if (key === '.' && !document.querySelector('.tv')) {
        // Next waiting task (an open task handles this itself).
        e.preventDefault();
        const next = nextWaiting(stateRef.current?.cells ?? []);
        if (next) goRef.current('inbox', next.id);
      } else if (key === 'k' && !typing) {
        e.preventDefault();
        goRef.current('history', 'search');
      } else if (/^[1-7]$/.test(key) && !typing) {
        e.preventDefault();
        goRef.current(NAV[Number(key) - 1].id);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  useEffect(
    // A Windows notification was clicked: open that task.
    () => hive().onNavigate((p) => (setPage((p.page as Page) || 'inbox'), setFocusCell(p.cellId ?? null))),
    []
  );

  if (!state) return <div style={{ padding: 40 }}>Opening the hive…</div>;
  const ctx = { state, refresh, act, toast, focusCell, go: (p: Page, cellId?: string) => (setPage(p), setFocusCell(cellId ?? null)) };
  goRef.current = ctx.go;
  stateRef.current = state;

  // Setup runs on first start, and until the first project is added (unless skipped).
  if (state.needsSetup || (!state.projects.length && !skipSetup))
    return (
      <HiveCtx.Provider value={ctx}>
        <Setup onSkip={() => setSkipSetup(true)} />
        <Toasts toasts={toasts} onClose={dismiss} />
      </HiveCtx.Provider>
    );

  const inbox = state.cells.filter((c) => !c.later && (NEEDS_YOU.includes(c.status) || c.status === 'honey')).length;
  const paused = state.config.paused;
  const Page = { hive: HivePage, inbox: InboxPage, bees: BeesPage, rules: RulesPage, projects: ProjectsPage, history: HistoryPage, settings: SettingsPage }[page];
  const hiveText = paused ? 'Hive paused' : `Hive awake · ${state.stats.running} working`;
  const azureText = state.config.azureOrg ? 'Azure DevOps connected' : 'Azure DevOps: not used';
  const azureDot = state.config.azureOrg ? 'var(--done)' : 'var(--sideMuted)';
  const navSub = (id: Page, i: number): string => {
    const key = `Ctrl+${i + 1}`;
    if (id === 'inbox') return inbox ? `${inbox} waiting for you · ${key}` : `Nothing waiting · ${key}`;
    if (id === 'settings' && problems) return `Health check: ${problems} problem${problems === 1 ? '' : 's'} · ${key}`;
    if (id === 'hive') return `${open} ${open === 1 ? 'cell' : 'cells'} open · ${key}`;
    return key;
  };
  const problems = state.healthProblems ?? 0;
  const open = state.cells.filter((c) => ACTIVE.includes(c.status)).length;

  return (
    <HiveCtx.Provider value={ctx}>
      <div className="app">
        <nav className={`side${collapsed ? ' collapsed' : ''}`} aria-label="Main">
          <div className="side-top">
            <button className="brand" onClick={() => ctx.go('settings', 'about')} aria-label="About AutoHive" {...tipFor('About AutoHive', `Version ${state.version}`)}>
              <Logo />
              <span className="nav-label">AutoHive</span>
            </button>
            <button
              className="side-toggle"
              onClick={toggleSide}
              title={iconsOnly ? undefined : 'Hide the sidebar (Ctrl+B)'}
              aria-label={collapsed ? 'Show the sidebar' : 'Hide the sidebar'}
              aria-expanded={!collapsed}
              {...tipFor(collapsed ? 'Show the sidebar' : 'Hide the sidebar', 'Ctrl+B')}
            >
              {collapsed ? '»' : '«'}
            </button>
          </div>
          <div className="nav">
            {NAV.map((n, i) => (
              <button
                key={n.id}
                aria-label={n.label}
                className={page === n.id ? 'on' : ''}
                aria-current={page === n.id ? 'page' : undefined}
                onClick={() => ctx.go(n.id)}
                {...tipFor(n.label, navSub(n.id, i))}
              >
                <Icon name={n.id} />
                <span className="nav-label">{n.label}</span>
                {n.id === 'inbox' && inbox > 0 && <span className="badge">{inbox}</span>}
                {n.id === 'settings' && problems > 0 && <span className="side-dot" aria-label={`${problems} problem${problems === 1 ? '' : 's'} in the Health check`} />}
              </button>
            ))}
          </div>
          <div className="status" aria-label="Hive status">
            <span className="srow" tabIndex={iconsOnly ? 0 : -1} {...tipFor(hiveText, `Mode: ${{ manual: 'Manual', semi: 'Semi-auto', full: 'Full auto' }[state.config.mode]}`)}>
              <span className="sicon" aria-hidden="true">
                <Icon name="hive" />
                <span className="dot" style={{ background: paused ? 'var(--sideMuted)' : 'var(--done)' }} />
              </span>
              <span className="dot" style={{ background: paused ? 'var(--sideMuted)' : 'var(--done)' }} />
              <span className="nav-label">{hiveText}</span>
            </span>
            <span className="srow" tabIndex={iconsOnly ? 0 : -1} {...tipFor(azureText, state.config.azureOrg ? undefined : 'Optional: for work items')}>
              <span className="sicon" aria-hidden="true">
                <Icon name="azure" />
                <span className="dot" style={{ background: azureDot }} />
              </span>
              <span className="dot" style={{ background: azureDot }} />
              <span className="nav-label">{azureText}</span>
            </span>
            <span className="nav-label muted-line">
              Mode: {{ manual: 'Manual', semi: 'Semi-auto', full: 'Full auto' }[state.config.mode]} · {open} {open === 1 ? 'cell' : 'cells'} open
            </span>
            <button className="nav-label version-link" onClick={() => ctx.go('settings', 'about')} title="About AutoHive">
              v{state.version}
            </button>
          </div>
        </nav>
        <main className="main">
          {!state.git.ok && (
            <div className="git-banner" role="alert">
              <div className="col" style={{ gap: 4, minWidth: 0 }}>
                <b>Git is needed</b>
                <span className="small">
                  AutoHive uses Git privately to record your folder before the bees work, so it can show and undo only their changes. Install Git for Windows (free, no account or
                  sign-in needed). New tasks wait until Git is found.
                </span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn primary" onClick={() => void hive().openExternal('https://git-scm.com/download/win')}>
                  Install Git for Windows
                </button>
                <button className="btn" onClick={() => act(async () => {
                  const g = await hive().checkGit();
                  if (!g.ok) throw new Error('Git is still not found. If you installed it just now, try again in a moment, or set its path in Settings → Connections.');
                }, 'Git found. New tasks can start.')}>
                  Check again
                </button>
              </div>
            </div>
          )}
          <Page />
        </main>
      </div>
      {tip &&
        createPortal(
          <div className="side-tip" role="tooltip" style={{ top: tip.top, left: tip.left }}>
            {tip.text}
            {tip.sub && <small>{tip.sub}</small>}
          </div>,
          document.body
        )}
      <WhatsNewCard />
      <Toasts toasts={toasts} onClose={dismiss} />
    </HiveCtx.Provider>
  );
}
