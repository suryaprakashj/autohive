import { Markdown, Portal } from './components';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { diffLines } from 'diff';
import type { Cell, ConflictDetail, FileChange, FileDiff, MergeChoice, MergeSegment } from '../shared/types';
import { cellLabel, hive, useHive } from './api';

type Row = { kind: 'same' | 'add' | 'del'; oldNo: number | null; newNo: number | null; text: string };
type Block = { rows: Row[]; folded: boolean };

/** Line-by-line comparison, with long unchanged stretches folded around the changes. */
function compare(before: string, after: string): Block[] {
  const rows: Row[] = [];
  let o = 1;
  let n = 1;
  for (const part of diffLines(before, after)) {
    const lines = part.value.replace(/\n$/, '').split('\n');
    for (const text of lines) {
      if (part.added) rows.push({ kind: 'add', oldNo: null, newNo: n++, text });
      else if (part.removed) rows.push({ kind: 'del', oldNo: o++, newNo: null, text });
      else rows.push({ kind: 'same', oldNo: o++, newNo: n++, text });
    }
  }
  const CONTEXT = 3;
  const near = rows.map((_, i) => rows.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((r) => r.kind !== 'same'));
  const blocks: Block[] = [];
  for (let i = 0; i < rows.length; ) {
    const fold = !near[i];
    let j = i;
    while (j < rows.length && !near[j] === fold) j++;
    const chunk = rows.slice(i, j);
    blocks.push({ rows: chunk, folded: fold && chunk.length > 1 });
    i = j;
  }
  return blocks;
}

/** Pair removed and added lines next to each other for the side-by-side view. */
function sideBySide(rows: Row[]): [Row | null, Row | null][] {
  const out: [Row | null, Row | null][] = [];
  for (let i = 0; i < rows.length; ) {
    if (rows[i].kind === 'same') {
      out.push([rows[i], rows[i]]);
      i++;
      continue;
    }
    const dels: Row[] = [];
    const adds: Row[] = [];
    while (i < rows.length && rows[i].kind === 'del') dels.push(rows[i++]);
    while (i < rows.length && rows[i].kind === 'add') adds.push(rows[i++]);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push([dels[k] ?? null, adds[k] ?? null]);
  }
  return out;
}

const STATUS = { added: ['A', 'var(--ok)', 'Added'], modified: ['M', 'var(--amber)', 'Changed'], deleted: ['D', 'var(--danger)', 'Deleted'] } as const;

/** A comment you wrote on one line in the comparison, for the Coder bee. */
export interface LineComment {
  id: string;
  file: string;
  /** Line number in the new file (or the old one, for a removed line). */
  line: number;
  side: 'new' | 'old';
  code: string;
  text: string;
}

/** Your line comments as one clear request for the Coder bee. */
export function commentsMessage(list: LineComment[]): string {
  const parts = list.map(
    (c, i) =>
      `${i + 1}. ${c.file}, line ${c.line} ${c.side === 'new' ? '(after the change)' : '(a removed line)'}:\n   \`${c.code.trim().slice(0, 200)}\`\n   → ${c.text.trim()}`
  );
  return `Line comments from the developer's review. Fix each one, at the line it names:\n\n${parts.join('\n\n')}`;
}

const KIND_TEXT = {
  both: 'Both changed the same lines',
  deletedByTeam: 'Your team deleted it; the bees changed it',
  deletedByBees: 'The bees deleted it; your team changed it',
  binary: 'Both changed this file (not text)'
} as const;

export function ChangesModal({ cell: given, onClose, startWithConflicts }: { cell: Cell; onClose: () => void; startWithConflicts?: boolean }) {
  const { act, state } = useHive();
  const cell = state.cells.find((c) => c.id === given.id) ?? given;
  const conflicts = cell.conflicts ?? [];
  const [conflict, setConflict] = useState<string | null>(startWithConflicts || conflicts.length ? conflicts[0]?.path ?? null : null);
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [split, setSplit] = useState(() => window.innerWidth > 1000);
  const [sure, setSure] = useState(false);
  const [comments, setComments] = useState<LineComment[]>([]);
  const canSend = ['honey', 'approval', 'escalated', 'question'].includes(cell.status) && cell.approvalKind !== 'push';
  const project = state.projects.find((p) => p.id === cell.projectId);
  const direct = (cell.workMode ?? project?.workMode) === 'direct';

  const load = async () => {
    try {
      const r = await hive().cellChanges(cell.id);
      const list = r.files;
      setFiles(list);
      setCanUndo(r.canUndo);
      setInfo(r.note);
      setPicked((p) => new Set([...p].filter((x) => list.some((f) => f.path === x))));
      setActive((a) => (a && list.some((f) => f.path === a) ? a : list[0]?.path ?? null));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [cell.id]);
  useEffect(() => setSure(false), [picked]);
  useEffect(() => {
    // A resolved conflict leaves the list: move on to the next one.
    if (conflict && !conflicts.some((c) => c.path === conflict)) setConflict(conflicts[0]?.path ?? null);
  }, [conflicts.map((c) => c.path).join('|')]);

  const all = files ?? [];
  const allPicked = all.length > 0 && picked.size === all.length;
  const toggle = (p: string) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(p)) n.delete(p);
    else n.add(p);
    return n;
  });
  const adds = all.reduce((s, f) => s + f.additions, 0);
  const dels = all.reduce((s, f) => s + f.deletions, 0);

  const undo = async () => {
    if (!sure) return setSure(true);
    const list = [...picked];
    const ok = await act(() => hive().undoFiles(cell.id, list), `Undid ${list.length} file${list.length === 1 ? '' : 's'}.`);
    if (ok) {
      setPicked(new Set());
      await load();
    }
  };

  return (
    <Portal>
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="changes" role="dialog" aria-modal="true" aria-label="Changes made by the bees">
        <header className="changes-head">
          <div className="col" style={{ gap: 2 }}>
            <h2 style={{ fontSize: 22 }}>{conflict ? 'Resolve conflicts' : 'Changes made by the bees'}</h2>
            <span className="small muted">
              {cellLabel(cell)} {cell.title} · {all.length} file{all.length === 1 ? '' : 's'} · <span className="ok">+{adds}</span> <span className="bad">−{dels}</span>
              {direct ? ' · in your project folder' : cell.branch ? ` · branch ${cell.branch}` : ''}
            </span>
          </div>
          <div className="row">
            {!conflict && <div className="toggle" role="group" aria-label="View">
              <button className={split ? 'on' : ''} onClick={() => setSplit(true)}>Side by side</button>
              <button className={split ? '' : 'on'} onClick={() => setSplit(false)}>Inline</button>
            </div>}
            <button className="btn" onClick={onClose}>Close</button>
          </div>
        </header>
        <div className="changes-body">
          <aside className="changes-files">
            <label className="check files-all">
              <input
                type="checkbox"
                disabled={!canUndo}
                checked={allPicked}
                ref={(el) => {
                  if (el) el.indeterminate = picked.size > 0 && !allPicked;
                }}
                onChange={() => setPicked(allPicked ? new Set() : new Set(all.map((f) => f.path)))}
              />
              Select all
            </label>
            <div className="files-list">
              {conflicts.length > 0 && (
                <div className="conflict-group">
                  <div className="group-title">
                    Conflicts after sync <span className="badge-n">{conflicts.length}</span>
                  </div>
                  {conflicts.map((c) => {
                    const name = c.path.split('/').pop();
                    return (
                      <div key={c.path} className={`file-row conflict${conflict === c.path ? ' on' : ''}`}>
                        <button onClick={() => setConflict(c.path)} title={c.path}>
                          <span className="st" aria-label="Conflict">!</span>
                          <span className="nm">
                            <b>{name}</b>
                            <span>{KIND_TEXT[c.kind]}</span>
                          </span>
                        </button>
                      </div>
                    );
                  })}
                  <div className="group-title" style={{ borderTop: '1px solid var(--line)' }}>Changed files</div>
                </div>
              )}
              {files === null && !error && <p className="muted small" style={{ padding: 12 }}>Reading the changes…</p>}
              {error && <p className="bad small" style={{ padding: 12 }}>{error}</p>}
              {files?.length === 0 && <p className="muted small" style={{ padding: 12 }}>No changes.</p>}
              {all.map((f) => {
                const [letter, color, word] = STATUS[f.status];
                const name = f.path.split('/').pop();
                const dir = f.path.slice(0, f.path.length - (name?.length ?? 0)).replace(/\/$/, '') || '(project root)';
                return (
                  <div key={f.path} className={`file-row${active === f.path && !conflict ? ' on' : ''}`}>
                    <input type="checkbox" aria-label={`Select ${f.path}`} disabled={!canUndo} checked={picked.has(f.path)} onChange={() => toggle(f.path)} />
                    <button onClick={() => (setActive(f.path), setConflict(null))} title={f.path}>
                      <span className="st" style={{ color, borderColor: color }} aria-label={word}>{letter}</span>
                      <span className="nm">
                        <b>{name}</b>
                        <span>{dir}</span>
                      </span>
                      {comments.some((c) => c.file === f.path) && (
                        <span className="cmt" title="Your line comments">
                          💬 {comments.filter((c) => c.file === f.path).length}
                        </span>
                      )}
                      <span className="ct">
                        {f.binary ? 'binary' : (
                          <>
                            <span className="ok">+{f.additions}</span> <span className="bad">−{f.deletions}</span>
                          </>
                        )}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="files-actions">
              {comments.length > 0 && (
                <button
                  className="btn primary"
                  disabled={!canSend}
                  title={canSend ? undefined : 'Wait until the bees stop working on this task.'}
                  onClick={async () => {
                    if (await act(() => hive().requestChanges(cell.id, commentsMessage(comments)), `Sent ${comments.length} line comment${comments.length === 1 ? '' : 's'} to the Coder bee.`)) {
                      setComments([]);
                      onClose();
                    }
                  }}
                >
                  Send {comments.length} comment{comments.length === 1 ? '' : 's'} to the Coder
                </button>
              )}
              {canUndo && (
                <button className="btn danger" disabled={!picked.size} onClick={undo}>
                  {sure ? `Click again to undo ${picked.size}` : `Undo selected (${picked.size})`}
                </button>
              )}
              <p className="small muted">
                {info
                  ? info
                  : direct
                    ? 'Only what the bees wrote is shown. Your own edits in Visual Studio and Get Latest are left out. Undo takes out the bees’ change and keeps your edits.'
                    : cell.status === 'honey'
                      ? 'Undo removes the change from the branch and updates the pull request.'
                      : 'Undo removes the change from the bees’ branch.'}
              </p>
            </div>
          </aside>
          <section className="changes-diff">
            {conflict ? (
              <ConflictView cellId={cell.id} file={conflict} key={conflict} onDone={load} />
            ) : active ? (
              <DiffView
                cellId={cell.id}
                file={active}
                split={split}
                askable={cell.status !== 'running' && state.runs.some((r) => r.cellId === cell.id && !r.ask)}
                key={active + String(all.length)}
                comments={comments.filter((c) => c.file === active)}
                onComment={(c) => setComments((cs) => [...cs, c])}
                onRemoveComment={(id) => setComments((cs) => cs.filter((x) => x.id !== id))}
              />
            ) : null}
          </section>
        </div>
      </div>
    </div>
    </Portal>
  );
}

/** The first line that changed, on the new side (where the editor should open). */
function firstChange(before: string, after: string): number | undefined {
  let line = 1;
  for (const part of diffLines(before, after)) {
    if (part.added) return line;
    if (part.removed) return line;
    line += part.count ?? 0;
  }
  return undefined;
}

/** Open the file at the changed line in Visual Studio (or VS Code, or its usual program). */
function OpenIn({ cellId, file, line, deleted }: { cellId: string; file: string; line?: number; deleted: boolean }) {
  const { toast } = useHive();
  const [ed, setEd] = useState<{ vs: boolean; code: boolean } | null>(null);
  useEffect(() => {
    void hive()
      .editors()
      .then(setEd)
      .catch(() => setEd({ vs: false, code: false }));
  }, []);
  if (deleted || !ed) return null;
  const open = (which: 'vs' | 'code' | 'default') =>
    hive()
      .openInEditor(cellId, file, line, which)
      .then((m) => toast(m))
      .catch((e) => toast((e as Error).message, true));
  return (
    <span className="open-in">
      {ed.vs && (
        <button className="btn small" onClick={() => void open('vs')} title={line ? `Opens at line ${line}` : undefined}>
          Open in Visual Studio
        </button>
      )}
      {ed.code && (
        <button className="btn small" onClick={() => void open('code')} title={line ? `Opens at line ${line}` : undefined}>
          Open in VS Code
        </button>
      )}
      {!ed.vs && !ed.code && (
        <button className="btn small" onClick={() => void open('default')}>
          Open
        </button>
      )}
    </span>
  );
}

function DiffView({
  cellId,
  file,
  split,
  comments = [],
  onComment,
  onRemoveComment,
  askable
}: {
  cellId: string;
  file: string;
  split: boolean;
  askable?: boolean;
  comments?: LineComment[];
  onComment?: (c: LineComment) => void;
  onRemoveComment?: (id: string) => void;
}) {
  const [d, setD] = useState<FileDiff | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<{ line: number; side: 'new' | 'old'; code: string } | null>(null);
  const [draft, setDraft] = useState('');
  useEffect(() => {
    hive().fileDiff(cellId, file).then(setD).catch((e) => setErr((e as Error).message));
  }, [cellId, file]);
  const blocks = useMemo(() => (d && !d.binary && !d.tooLarge ? compare(d.before, d.after) : []), [d]);

  if (err) return <p className="bad" style={{ padding: 16 }}>{err}</p>;
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;
  if (d.binary) return <p className="muted" style={{ padding: 16 }}>{file} is a binary file, so it can't be shown as text.</p>;
  if (d.tooLarge) return <p className="muted" style={{ padding: 16 }}>{file} is too large to compare here. Open it in your editor.</p>;

  const num = (n: number | null) => <td className="ln">{n ?? ''}</td>;
  /** A line number you can click to comment on that line. */
  const cnum = (n: number | null, side: 'new' | 'old', code: string) =>
    n == null || !onComment ? (
      num(n)
    ) : (
      <td
        className="ln can-comment"
        title="Comment on this line"
        role="button"
        tabIndex={0}
        onClick={() => (setEditing({ line: n, side, code }), setDraft(''))}
        onKeyDown={(e) => e.key === 'Enter' && (setEditing({ line: n, side, code }), setDraft(''))}
      >
        {n}
      </td>
    );
  const here = (line: number | null, side: 'new' | 'old') => (line == null ? [] : comments.filter((c) => c.line === line && c.side === side));
  const commentRow = (line: number | null, side: 'new' | 'old', cols: number) => {
    const saved = here(line, side);
    const isEditing = editing && line != null && editing.line === line && editing.side === side;
    if (!saved.length && !isEditing) return null;
    return (
      <tr className="comment-row">
        <td colSpan={cols}>
          <div className="line-comment">
            {saved.map((c) => (
              <div key={c.id} className="saved">
                <span className="grow">💬 {c.text}</span>
                <button className="linkbtn small" onClick={() => onRemoveComment?.(c.id)}>
                  Remove
                </button>
              </div>
            ))}
            {isEditing && (
              <>
                <textarea className="input" rows={2} autoFocus placeholder={`What should change on line ${line}?`} value={draft} onChange={(e) => setDraft(e.target.value)} />
                <div className="row">
                  <button
                    className="btn small primary"
                    disabled={!draft.trim()}
                    onClick={() => {
                      onComment?.({ id: `lc${Date.now().toString(36)}`, file, line: line!, side, code: editing!.code, text: draft.trim() });
                      setEditing(null);
                    }}
                  >
                    Add comment
                  </button>
                  <button className="btn small" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </div>
              </>
            )}
          </div>
        </td>
      </tr>
    );
  };
  return (
    <div className="diff-wrap">
      <div className="diff-title">
        <div className="diff-file-row">
          <code>{file}</code>
          <OpenIn cellId={cellId} file={file} line={firstChange(d.before, d.after)} deleted={d.after === '' && d.before !== ''} />
        </div>
        {onComment && <span className="small muted">Click a line number to comment on that line for the Coder bee.</span>}
        {split && (
          <span className="small muted">
            <span>Before</span>
            <span>After</span>
          </span>
        )}
      </div>
      <table className={`diff ${split ? 'sbs' : 'inline'}`}>
        {split ? (
          <colgroup>
            <col style={{ width: 52 }} />
            <col />
            <col style={{ width: 52 }} />
            <col />
          </colgroup>
        ) : (
          <colgroup>
            <col style={{ width: 46 }} />
            <col style={{ width: 46 }} />
            <col />
          </colgroup>
        )}
        <tbody>
          {blocks.map((b, bi) =>
            b.folded && !open.has(bi) ? (
              <tr key={bi} className="fold">
                <td colSpan={split ? 4 : 3}>
                  <button onClick={() => setOpen(new Set([...open, bi]))}>Show {b.rows.length} unchanged lines</button>
                </td>
              </tr>
            ) : split ? (
              sideBySide(b.rows).map(([l, r], i) => {
                const line = r?.newNo ?? null;
                const oldOnly = !r && l?.kind === 'del' ? l.oldNo : null;
                return (
                  <Fragment key={`${bi}-${i}`}>
                    <tr className={here(line, 'new').length || here(oldOnly, 'old').length ? 'has-comment' : undefined}>
                      {oldOnly != null ? cnum(oldOnly, 'old', l!.text) : num(l?.oldNo ?? null)}
                      <td className={`code ${l?.kind === 'del' ? 'del' : l ? '' : 'empty'}`}>{l?.text}</td>
                      {cnum(line, 'new', r?.text ?? '')}
                      <td className={`code ${r?.kind === 'add' ? 'add' : r ? '' : 'empty'}`}>{r?.text}</td>
                    </tr>
                    {commentRow(line, 'new', 4)}
                    {commentRow(oldOnly, 'old', 4)}
                  </Fragment>
                );
              })
            ) : (
              b.rows.map((r, i) => {
                const side: 'new' | 'old' = r.newNo != null ? 'new' : 'old';
                const line = r.newNo ?? r.oldNo;
                return (
                  <Fragment key={`${bi}-${i}`}>
                    <tr className={here(line, side).length ? 'has-comment' : undefined}>
                      {side === 'old' ? cnum(r.oldNo, 'old', r.text) : num(r.oldNo)}
                      {cnum(r.newNo, 'new', r.text)}
                      <td className={`code ${r.kind === 'add' ? 'add' : r.kind === 'del' ? 'del' : ''}`}>
                        <span className="sign">{r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '}</span>
                        {r.text}
                      </td>
                    </tr>
                    {commentRow(line, side, 3)}
                  </Fragment>
                );
              })
            )
          ).flatMap((rows, bi) => {
            const b = blocks[bi];
            if (!askable || (b.folded && !open.has(bi)) || !b.rows.some((r) => r.kind !== 'same')) return [rows];
            const changed = b.rows.filter((r) => r.kind !== 'same');
            const line = changed.find((r) => r.newNo != null)?.newNo ?? changed[0].oldNo ?? undefined;
            const hunk = b.rows.map((r) => `${r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}${r.text}`).join('\n');
            return [
              rows,
              <tr key={`why-${bi}`} className="why-row">
                <td colSpan={split ? 4 : 3}>
                  <WhyBox cellId={cellId} file={file} line={line} hunk={hunk} />
                </td>
              </tr>
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Why? on a changed block: the bee that made it explains it, from its own conversation (read-only). */
function WhyBox({ cellId, file, line, hunk }: { cellId: string; file: string; line?: number; hunk: string }) {
  const { state, act } = useHive();
  const cell = state.cells.find((c) => c.id === cellId);
  const asks = (cell?.asks ?? []).filter((a) => a.about?.file === file && a.about?.line === line);
  const [more, setMore] = useState('');
  const asking = (cell?.asks ?? []).some((a) => a.status === 'asking');
  const ask = (q: string) => act(() => hive().askAbout(cellId, q, { file, line, hunk }));
  if (!asks.length)
    return (
      <button className="linkbtn small why-btn" disabled={asking} onClick={() => ask('Why did you make this change?')} data-whatsnew="why">
        Why? <span className="muted">Ask the bee about this change{line ? ` (line ${line})` : ''}</span>
      </button>
    );
  return (
    <div className="why-box">
      {asks.map((a) => (
        <div key={a.id} className="col" style={{ gap: 4 }}>
          <span className="small muted">
            You: {a.q}
            {a.fromSaved ? ' · answered from the saved answers' : ''}
          </span>
          {a.status === 'asking' ? <span className="small muted">The {a.bee} is looking…</span> : <div className="why-answer">
              <Markdown text={a.a ?? ''} />
            </div>}
        </div>
      ))}
      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
        <input
          className="input grow"
          placeholder="Ask more about this change"
          value={more}
          onChange={(e) => setMore(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === 'Enter' && more.trim() && !asking) {
              if (await ask(more)) setMore('');
            }
          }}
        />
        <button className="btn small" disabled={!more.trim() || asking} onClick={async () => (await ask(more)) && setMore('')}>
          Ask
        </button>
      </div>
    </div>
  );
}

/** Show only a few lines around the conflicts; the rest can be opened. */
function SameText({ text, first, last }: { text: string; first: boolean; last: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
  const KEEP = 3;
  if (open || lines.length <= KEEP * 2 + 1) return <pre className="merge-same">{lines.join('\n')}</pre>;
  const head = first ? [] : lines.slice(0, KEEP);
  const tail = last ? [] : lines.slice(-KEEP);
  const hidden = lines.length - head.length - tail.length;
  return (
    <>
      {head.length > 0 && <pre className="merge-same">{head.join('\n')}</pre>}
      <button className="merge-fold" onClick={() => setOpen(true)}>Show {hidden} unchanged lines</button>
      {tail.length > 0 && <pre className="merge-same">{tail.join('\n')}</pre>}
    </>
  );
}

function ConflictView({ cellId, file, onDone }: { cellId: string; file: string; onDone: () => void }) {
  const { act } = useHive();
  const [d, setD] = useState<ConflictDetail | null>(null);
  const [err, setErr] = useState('');
  const [choices, setChoices] = useState<(MergeChoice | null)[]>([]);
  useEffect(() => {
    hive()
      .conflictDetail(cellId, file)
      .then((x) => {
        setD(x);
        setChoices(x.segments.filter((s) => s.kind === 'conflict').map(() => null));
      })
      .catch((e) => setErr((e as Error).message));
  }, [cellId, file]);
  if (err) return <p className="bad" style={{ padding: 16 }}>{err}</p>;
  if (!d) return <p className="muted" style={{ padding: 16 }}>Loading…</p>;

  const resolve = async (pick: Parameters<ReturnType<typeof hive>['resolveConflict']>[2], msg: string) => {
    if (await act(() => hive().resolveConflict(cellId, file, pick), msg)) onDone();
  };

  if (d.kind !== 'both') {
    const teamText = d.kind === 'deletedByTeam' ? 'Deleted by your team' : d.kind === 'binary' ? 'Your team’s version' : null;
    const beesText = d.kind === 'deletedByBees' ? 'Deleted by the bees' : d.kind === 'binary' ? 'The bees’ version' : null;
    const preview = (t: string | null, gone: string | null) =>
      gone && t === null ? <p className="muted merge-gone">{gone}</p> : d.kind === 'binary' || d.tooLarge ? <p className="muted merge-gone">{gone ?? 'Cannot be shown as text.'}</p> : <pre className="merge-same merge-preview">{(t ?? '').split('\n').slice(0, 200).join('\n')}</pre>;
    return (
      <div className="merge">
        <div className="diff-title">
          <code>{file}</code>
          <span className="small muted">{KIND_TEXT[d.kind]}. Choose which version to keep.</span>
        </div>
        <div className="merge-sides">
          <div className="merge-side">
            <div className="merge-label">Left · your team’s version (from the server)</div>
            {preview(d.team, teamText)}
            <button className="btn" onClick={() => resolve({ side: 'team' }, 'Kept your team’s version.')}>Take left</button>
          </div>
          <div className="merge-side">
            <div className="merge-label">Right · the bees’ version</div>
            {preview(d.bees, beesText)}
            <button className="btn" onClick={() => resolve({ side: 'bees' }, 'Kept the bees’ version.')}>Take right</button>
          </div>
        </div>
      </div>
    );
  }

  const n = choices.length;
  const chosen = choices.filter(Boolean).length;
  const set = (i: number, c: MergeChoice) => setChoices((cs) => cs.map((x, k) => (k === i ? (x === c ? null : c) : x)));
  let ci = -1;
  return (
    <div className="merge">
      <div className="diff-title merge-bar">
        <div className="col" style={{ gap: 2 }}>
          <code>{file}</code>
          <span className="small muted">
            Lines only one side changed are already merged. Choose for each of the {n} conflict{n === 1 ? '' : 's'}: left is your team’s version, right is the bees’.
          </span>
        </div>
        <div className="row">
          <button className="btn small" onClick={() => setChoices(choices.map(() => 'team'))}>Take all left</button>
          <button className="btn small" onClick={() => setChoices(choices.map(() => 'bees'))}>Take all right</button>
          <button className="btn small primary" disabled={chosen < n} onClick={() => resolve({ choices: choices as MergeChoice[] }, 'Merged. The file in your folder is updated.')}>
            Merge selected ({chosen}/{n})
          </button>
        </div>
      </div>
      <div className="merge-body">
        {d.segments.map((s: MergeSegment, i) => {
          if (s.kind === 'same') return <SameText key={i} text={s.text} first={i === 0} last={i === d.segments.length - 1} />;
          ci++;
          const k = ci;
          const c = choices[k];
          return (
            <div key={i} className="merge-block" aria-label={`Conflict ${k + 1} of ${n}`}>
              <div className="merge-block-head">
                <b>Conflict {k + 1} of {n}</b>
                <div className="row" style={{ gap: 6 }}>
                  <button className={`btn small${c === 'team' ? ' primary' : ''}`} aria-pressed={c === 'team'} onClick={() => set(k, 'team')}>Take left</button>
                  <button className={`btn small${c === 'bees' ? ' primary' : ''}`} aria-pressed={c === 'bees'} onClick={() => set(k, 'bees')}>Take right</button>
                  <button className={`btn small${c === 'both' ? ' primary' : ''}`} aria-pressed={c === 'both'} onClick={() => set(k, 'both')}>Take both</button>
                </div>
              </div>
              <div className="merge-sides">
                <div className={`merge-side team${c === 'team' || c === 'both' ? ' picked' : c ? ' dropped' : ''}`}>
                  <div className="merge-label">Left · your team</div>
                  <pre>{s.team.replace(/\r?\n$/, '') || '(nothing: your team removed these lines)'}</pre>
                </div>
                <div className={`merge-side bees${c === 'bees' || c === 'both' ? ' picked' : c ? ' dropped' : ''}`}>
                  <div className="merge-label">Right · the bees</div>
                  <pre>{s.bees.replace(/\r?\n$/, '') || '(nothing: the bees removed these lines)'}</pre>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
