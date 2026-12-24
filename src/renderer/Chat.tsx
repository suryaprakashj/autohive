import { useEffect, useState } from 'react';
import type { AccessRequest, Cell } from '../shared/types';
import { hive, useHive } from './api';
import { AttachArea, type PendingFile } from './components';
import type { ThreadMessage } from '../shared/types';
import { Bubble } from './Thread';

const OPEN_STATUSES = ['queued', 'running', 'approval', 'question', 'escalated', 'honey'];

/** Can this message of yours be edited (it went to the bee in the step the task is at)? The engine checks again. */
export const editable = (m: ThreadMessage, cell: Cell) => m.from === 'you' && !!m.via && OPEN_STATUSES.includes(cell.status) && (m.stage === undefined || m.stage === cell.stageIndex);

/** Your message, being edited: what an edit removes is said before you send. */
export function EditBubble({ m, cell, onDone }: { m: ThreadMessage; cell: Cell; onDone: () => void }) {
  const { act } = useHive();
  const [text, setText] = useState(m.text);
  const [impact, setImpact] = useState<{ replies: number; files: number; running: boolean; ok: boolean; why?: string } | null>(null);
  useEffect(() => {
    void hive()
      .editImpact(cell.id, m.id)
      .then(setImpact)
      .catch(() => setImpact({ replies: 0, files: 0, running: false, ok: false, why: 'This message cannot be edited now.' }));
  }, [cell.id, m.id]);
  const send = async () => {
    if (!impact?.ok || !text.trim() || text.trim() === m.text) return;
    if (await act(() => hive().editMessage(cell.id, m.id, text), impact.running ? 'Stopped. The bee answers your edited message.' : 'Sent again. The bee answers your edited message.')) onDone();
  };
  const bits: string[] = [];
  if (impact?.ok && impact.replies) bits.push(`removes ${impact.replies} repl${impact.replies === 1 ? 'y' : 'ies'}`);
  if (impact?.ok && impact.files) bits.push(`undoes ${impact.files} file change${impact.files === 1 ? '' : 's'}`);
  const removes = bits.length ? `This ${bits.join(' and ')}.` : '';
  return (
    <div className="bubble you editing" role="group" aria-label="Edit your message">
      <textarea
        className="input"
        rows={Math.min(8, Math.max(2, text.split('\n').length))}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onDone();
          }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
        aria-label="Your message"
      />
      {impact && !impact.ok && <span className="small bad">{impact.why}</span>}
      {impact?.ok && (removes || impact.running) && (
        <span className="small">
          {impact.running ? 'The bee is working: it stops first. ' : ''}
          {removes}
        </span>
      )}
      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
        <span className="small muted grow">Ctrl+Enter sends · Esc cancels</span>
        <button className="btn small" onClick={onDone}>
          Cancel
        </button>
        <button className="btn small primary" disabled={!impact?.ok || !text.trim() || text.trim() === m.text} onClick={send}>
          {impact?.running ? 'Stop and send' : 'Send'}
        </button>
      </div>
    </div>
  );
}

/** Your message: with Edit (like Claude), and its earlier wording when you edited it. */
export function YouBubble({ m, cell, onEdit }: { m: ThreadMessage; cell: Cell; onEdit?: () => void }) {
  const [earlier, setEarlier] = useState(false);
  return (
    <div className="bubble you">
      <div className="row small muted you-head">
        <span className="grow">
          You · {new Date(m.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          {m.earlier?.length ? ' · edited' : ''}
        </span>
        {onEdit && (
          <button className="linkbtn small edit-btn" onClick={onEdit} aria-label="Edit this message" data-whatsnew="edit-message">
            Edit
          </button>
        )}
      </div>
      <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>
      {m.files?.length ? <div className="small muted">Attached: {m.files.join(', ')}</div> : null}
      {!!m.earlier?.length && (
        <>
          <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => setEarlier(!earlier)} aria-expanded={earlier}>
            {earlier ? 'Hide what you wrote before' : 'Show what you wrote before'}
          </button>
          {earlier &&
            m.earlier.map((e, i) => (
              <div key={i} className="small earlier">
                {e.text}
              </div>
            ))}
        </>
      )}
    </div>
  );
}

/** Long bee answers fold up in the chat (they are shown in full above it, or in the step details). */
function ChatBubble({ m, cell, editing, onEdit, onDoneEdit }: { m: ThreadMessage; cell: Cell; editing?: boolean; onEdit?: () => void; onDoneEdit?: () => void }) {
  const { act } = useHive();
  if (m.from === 'you') return editing ? <EditBubble m={m} cell={cell} onDone={onDoneEdit!} /> : <YouBubble m={m} cell={cell} onEdit={onEdit} />;
  const long = m.from === 'bee' && m.text.length > 700;
  const [open, setOpen] = useState(false);
  // A reading bee was asked for a change it cannot make: send your words to the bee that changes code.
  const thread = cell.thread ?? [];
  const i = thread.findIndex((x) => x.id === m.id);
  const asked = m.toCoder ? [...thread.slice(0, i)].reverse().find((x) => x.from === 'you')?.text : undefined;
  const latest = i === thread.length - 1;
  const send = asked && latest && !['running', 'queued', 'merged', 'handed', 'cancelled'].includes(cell.status) && (
    <div className="row to-coder">
      <span className="small muted">This bee can only read. The Coder can make the change you asked for.</span>
      <button className="btn small primary" onClick={() => act(() => hive().sendToCoder(cell.id, asked), 'Sent to the Coder.')}>
        Send to the Coder
      </button>
    </div>
  );
  if (!long)
    return (
      <div className="col" style={{ gap: 6 }}>
        <Bubble m={m} latest={false} />
        {send}
      </div>
    );
  return (
    <div className={`clamp${open ? ' open' : ''}`}>
      <Bubble m={m} latest={false} />
      <button className="linkbtn small clamp-btn" onClick={() => setOpen(!open)}>
        {open ? 'Show less' : 'Show more'}
      </button>
      {send}
    </div>
  );
}

const FINISHED = ['merged', 'handed', 'cancelled'];

/** What happens when you send, in the words the chat box shows. */
function sendHint(cell: Cell): string {
  if (cell.status === 'running' || cell.status === 'queued') return 'The bee is working: your message goes in its next turn.';
  if (cell.status === 'question') return 'This is your answer: the bee carries on with it.';
  return 'The bee answers here, then the task waits for you as before.';
}

/**
 * Talk to the bees at any time, like a Claude chat: ask why, correct it, give it a log or a file.
 * The bee keeps its own conversation for the task, so it remembers what it read and what you said.
 */
export function ChatBox({ cell, compact }: { cell: Cell; compact?: boolean }) {
  const { act } = useHive();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [all, setAll] = useState(!compact);
  const thread = cell.thread ?? [];
  // Compact: only the back-and-forth since your first message (the bee's step answers are shown above it).
  const firstYou = thread.findIndex((m) => m.from === 'you');
  const shown = all ? thread : firstYou < 0 ? [] : thread.slice(Math.max(firstYou, thread.length - 4));
  const busy = cell.status === 'queued' && !!cell.chat;
  const [editing, setEditing] = useState<string | null>(null);
  const bubble = (m: ThreadMessage) => (
    <ChatBubble key={m.id} m={m} cell={cell} editing={editing === m.id} onEdit={editable(m, cell) ? () => setEditing(m.id) : undefined} onDoneEdit={() => setEditing(null)} />
  );
  if (FINISHED.includes(cell.status)) {
    if (!thread.length) return null;
    return (
      <div className="chat">
        <div className="chat-head">
          <b>Conversation with the bees</b>
        </div>
        <div className="thread">{shown.map((m) => <ChatBubble key={m.id} m={m} cell={cell} />)}</div>
        {!all && thread.length > shown.length && (
          <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => setAll(true)}>
            Show the whole conversation ({thread.length} messages)
          </button>
        )}
      </div>
    );
  }
  const send = async () => {
    const names = files.map((f) => f.name);
    const ok = await act(async () => {
      if (files.length) await hive().addAttachments(cell.id, files.map((f) => ({ name: f.name, data: f.data })));
      await hive().chat(cell.id, text.trim() || 'See the attached files.', names);
    }, cell.status === 'running' || cell.status === 'queued' ? 'Sent. The bee reads it in its next turn.' : 'Sent. The bee answers in a moment.');
    if (ok) {
      setText('');
      setFiles([]);
    }
  };
  return (
    <div className="chat" aria-label="Chat with the bees">
      <div className="chat-head">
        <b>Talk to the bees</b>
        <span className="small muted">Ask why, correct it, or give it a log or a file.</span>
      </div>
      {thread.length > 0 && (
        <>
          {!all && thread.length > shown.length && (
            <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => setAll(true)}>
              Show the whole conversation ({thread.length} message{thread.length === 1 ? '' : 's'})
            </button>
          )}
          {shown.length > 0 && <div className="thread">{shown.map(bubble)}</div>}
        </>
      )}
      {busy && <div className="small muted">The bee is answering…</div>}
      <AttachArea files={files} onChange={setFiles}>
        <textarea
          className="input"
          rows={compact ? 2 : 3}
          placeholder="Write to the bee, e.g. “Why do you think it is the users table?” or “That procedure is fine, look at the scheduler instead.”"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (text.trim() || files.length) void send();
            }
            if (e.key === 'ArrowUp' && !text && !files.length) {
              // Up arrow in an empty box: edit your last message (like Claude and Teams).
              const last = [...thread].reverse().find((m) => editable(m, cell));
              if (last) {
                e.preventDefault();
                if (!shown.some((m) => m.id === last.id)) setAll(true);
                setEditing(last.id);
              }
            }
          }}
        />
      </AttachArea>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small muted">
          {sendHint(cell)} Ctrl+Enter sends{thread.some((m) => editable(m, cell)) ? '; ↑ edits your last message' : ''}.
        </span>
        <button className="btn primary" disabled={busy || (!text.trim() && !files.length)} onClick={send}>
          Send
        </button>
      </div>
    </div>
  );
}

/** A bee asks to read another project, like Claude's permission prompt. */
export function AccessCards({ cell }: { cell: Cell }) {
  const reqs = cell.pendingAccess ?? [];
  if (!reqs.length) return null;
  return (
    <div className="col" style={{ gap: 10 }}>
      {reqs.map((r) => (
        <AccessCard key={r.id} cell={cell} req={r} />
      ))}
    </div>
  );
}

function AccessCard({ cell, req }: { cell: Cell; req: AccessRequest }) {
  const { act } = useHive();
  const [extra, setExtra] = useState<{ name: string; path: string }[]>([]);
  const choices = [...req.candidates, ...extra.map((e) => ({ ...e, from: 'You chose', projectId: undefined }))];
  const [pick, setPick] = useState<string>(choices[0]?.path ?? '');
  const chosen = choices.find((c) => c.path === pick);
  const choose = async () => {
    const dir = await hive().chooseFolder(`Choose the folder of ${req.name}`);
    if (!dir) return;
    const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? req.name;
    setExtra([...extra.filter((e) => e.path !== dir), { name, path: dir }]);
    setPick(dir);
  };
  const answer = (a: 'task' | 'always' | 'deny') =>
    act(
      () => hive().grantAccess(cell.id, req.id, a, a === 'deny' ? undefined : pick, chosen?.projectId ? chosen.name : req.name),
      a === 'deny' ? 'The bee carries on without it.' : a === 'always' ? `Allowed. ${req.name} is now a connected project (read only).` : 'Allowed for this task. The bee carries on.'
    );
  return (
    <div className="access-card" role="group" aria-label={`Request to read ${req.name}`}>
      <div className="row" style={{ gap: 8, flexWrap: 'nowrap', alignItems: 'flex-start' }}>
        <span className="access-icon" aria-hidden>
          🔍
        </span>
        <div className="col grow" style={{ gap: 4 }}>
          <div>
            <b>The {req.bee} bee wants to read {req.name}</b>
            <span className="small muted"> · read only, it never changes anything there</span>
          </div>
          {req.why && <div className="small">{req.why}</div>}
        </div>
      </div>
      {choices.length > 0 ? (
        <div className="col" style={{ gap: 6 }} role="radiogroup" aria-label="Which folder">
          <span className="small muted">Which folder is it?</span>
          {choices.map((c) => (
            <label key={c.path} className={`access-opt${pick === c.path ? ' on' : ''}`}>
              <input type="radio" name={`acc-${req.id}`} checked={pick === c.path} onChange={() => setPick(c.path)} />
              <span className="col" style={{ gap: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{c.name}</span>
                <span className="small muted path">{c.path}</span>
              </span>
              <span className="chip outline small">{c.from}</span>
            </label>
          ))}
        </div>
      ) : (
        <p className="small muted">AutoHive did not find a folder with that name in your projects or Visual Studio workspaces. Choose it, or deny.</p>
      )}
      <div className="row">
        <button className="btn primary" disabled={!pick} onClick={() => answer('task')}>
          Allow for this task
        </button>
        <button className="btn" disabled={!pick} onClick={() => answer('always')} title="Adds it as a connected project, so the bees can read it in every task of this project">
          Always allow
        </button>
        <button className="btn" onClick={() => answer('deny')}>
          Deny
        </button>
        <button className="linkbtn small" onClick={choose}>
          Choose another folder…
        </button>
      </div>
    </div>
  );
}

const LEVEL: Record<string, string> = { simple: 'Simple bug', medium: 'Medium bug', complex: 'Complex bug' };

/** How hard the bees found the bug, why, and the buttons to change their mind. */
export function LevelLine({ cell, buttons = true }: { cell: Cell; buttons?: boolean }) {
  const { act } = useHive();
  if (!cell.isBug) return null;
  const open = !['honey', 'merged', 'handed', 'cancelled'].includes(cell.status);
  const pastFix = cell.fixReady && ['approval', 'running', 'queued'].includes(cell.status) && cell.approvalKind !== 'quickfix';
  const label = cell.level ? LEVEL[cell.level] : cell.depth === 'quick' ? 'Quick fix (your choice)' : cell.depth === 'full' ? 'Full investigation (your choice)' : null;
  const canQuick = open && buttons && !pastFix && cell.level !== 'simple' && cell.depth !== 'quick';
  const canFull = open && buttons && !pastFix && cell.level !== 'complex' && cell.depth !== 'full';
  if (!label && !canQuick && !canFull) return null;
  return (
    <div className="level-line">
      {label && <span className={`chip level-${cell.level ?? 'set'}`}>{label}</span>}
      {cell.levelWhy && <span className="small">{cell.levelWhy}</span>}
      {(canQuick || canFull) && (
        <span className="row" style={{ gap: 6, marginLeft: 'auto' }}>
          {canQuick && (
            <button className="btn small" onClick={() => act(() => hive().setDepth(cell.id, 'quick'), 'The Investigator gives the cause and the fix now.')}>
              This is simple, just fix it
            </button>
          )}
          {canFull && (
            <button className="btn small" onClick={() => act(() => hive().setDepth(cell.id, 'full'), 'The Investigator looks into it fully.')}>
              Investigate fully
            </button>
          )}
        </span>
      )}
    </div>
  );
}
