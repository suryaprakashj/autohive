import { useEffect, useState } from 'react';
import { lineFor } from '../../shared/types';
import type { Cell } from '../../shared/types';
import { cellLabel, currentBee, hhmm, laterLabel, needsYou, STATUS, useHive } from '../api';
import { TaskView } from '../TaskView';

const KIND: Record<string, string> = { approval: 'Approve', question: 'Answer a question', escalated: 'Bee is stuck', honey: 'Review pull request' };

/** What the task waits for, in a few words (the list on the left). */
function waitsFor(c: Cell, bees: ReturnType<typeof useHive>['state']['bees']): string {
  if (c.later) return `Later · ${laterLabel(c).replace(/^until /, '')}`;
  if (c.status === 'running' || c.status === 'queued') {
    const b = currentBee(c, bees);
    return `${b?.step ? `${b.name} bee · ${b.step}` : `${b?.name ?? 'The'} bee`} ${c.status === 'running' ? 'is answering' : 'answers next'}`;
  }
  if (c.status === 'approval' && c.approvalKind === 'push') return 'Approve push';
  if (c.status === 'approval' && c.approvalKind === 'quickfix') return 'Cause found, with the fix';
  if (c.status === 'question' && (c.pendingAccess ?? []).length) return 'Asks to read another project';
  if (c.status === 'approval' && c.approvalKind === 'rootcause') return 'Root cause found: your decision';
  if (c.status === 'question' && (c.thread ?? []).some((m) => m.text.includes('```autohive-checks'))) return 'Checks to run';
  if (c.status === 'escalated' && c.note === 'You stopped the bee.') return 'You stopped it';
  if (c.status === 'honey' && !lineFor(c, bees).some((b) => b.tools.includes('edit'))) return 'Answer ready';
  if (c.status === 'approval') {
    const b = currentBee(c, bees);
    return `Approve ${b?.step ? `the ${b.step} step` : `${b?.name ?? ''} step`}`;
  }
  if (c.status === 'honey' && c.workMode === 'direct') return 'Review changes';
  return KIND[c.status] ?? STATUS[c.status].label;
}

export function InboxPage() {
  const { state, focusCell } = useHive();
  const open = state.cells.filter((c) => c.status !== 'cancelled' && !c.hidden);
  const decide = open.filter(needsYou);
  // You replied and the bees are on it: the task stays here, greyed, so you can follow it.
  const withBees = open.filter((c) => !c.later && !!c.withBees && ['running', 'queued'].includes(c.status));
  const review = open.filter((c) => c.status === 'honey' && !c.later);
  const later = open.filter((c) => !!c.later);
  const groups: [string, Cell[], string][] = [
    ['Waiting for you', decide, 'decide'],
    ['Bees working on your reply', withBees, 'bees'],
    ['Ready for your review', review, 'review'],
    ['Later', later, 'later']
  ];
  const all = groups.flatMap((g) => g[1]);
  const [sel, setSel] = useState<string | null>(focusCell);
  // Narrow windows: the task replaces the list once you open one (Back to the list).
  const [opened, setOpened] = useState(!!focusCell);
  useEffect(() => {
    if (focusCell) {
      setSel(focusCell);
      setOpened(true);
    }
  }, [focusCell]);
  const pick = (id: string) => {
    setSel(id);
    setOpened(true);
  };
  // Keep showing the task you picked while the bees work on your reply, even once it leaves every group.
  const picked = state.cells.find((c) => c.id === sel && c.status !== 'cancelled');
  const cur = all.find((c) => c.id === sel) ?? picked ?? all[0];

  return (
    <>
      <div className="head">
        <div>
          <h1>Inbox</h1>
          <p>
            {decide.length} {decide.length === 1 ? 'task waits' : 'tasks wait'} for you, {review.length} ready for review
            {withBees.length ? `, ${withBees.length} with the bees after your reply` : ''}
            {later.length ? `, ${later.length} for later` : ''}. Everything else the bees handle.
          </p>
        </div>
      </div>
      {!all.length && !cur ? (
        <div className="empty">Nothing needs you right now.</div>
      ) : (
        <div className={`split inbox-split${opened && cur ? ' has-detail' : ''}`}>
          <div className="ilist" role="list">
            {groups.map(([label, list, key]) =>
              list.length ? (
                <div key={key} className="col" style={{ gap: 8 }}>
                  <h3 className={`ilist-head small muted g-${key}`}>
                    {label} · {list.length}
                  </h3>
                  {list.map((c) => (
                    <button key={c.id} role="listitem" className={`iitem g-${key}${c.id === cur?.id ? ' on' : ''}`} onClick={() => pick(c.id)} aria-current={c.id === cur?.id}>
                      <span className={`hex${key === 'later' ? ' later-hex' : ''}`} style={{ width: 22, height: 25, flex: 'none', marginTop: 2, background: key === 'later' ? undefined : STATUS[c.status].color }} />
                      <span className="col" style={{ gap: 3, minWidth: 0 }}>
                        <span className="small iitem-kind">{waitsFor(c, state.bees)}</span>
                        <span style={{ fontWeight: 600 }}>{c.title}</span>
                        {c.status === 'escalated' && c.stop?.why && !c.later && <span className="small stop-mini">{c.stop.why}</span>}
                        <span className="small muted">{[cellLabel(c), hhmm(c.updatedAt)].filter(Boolean).join(' · ')}</span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : null
            )}
            {!all.length && <div className="small muted">Nothing else waits for you.</div>}
          </div>
          <div className="idetail">
            {cur && (
              <>
                <button className="btn small back" onClick={() => setOpened(false)}>
                  ← Back to the list
                </button>
                <TaskView key={cur.id} cell={cur} onSelect={pick} />
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
