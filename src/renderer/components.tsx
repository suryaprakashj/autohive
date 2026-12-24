import { ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { hive, type Toast } from './api';
import { FileTile, isImage, PreviewModal, previewPending, usePendingThumb } from './Preview';

export function Logo({ size = 30, dark = false }: { size?: number; dark?: boolean }) {
  return (
    <svg width={size} height={size * 1.13} viewBox="0 0 30 34" aria-hidden="true">
      <polygon points="15,1 29,9 29,25 15,33 1,25 1,9" style={{ fill: dark ? 'var(--side-on)' : 'var(--logo)' }} />
      <polygon points="15,10 21,13.5 21,20.5 15,24 9,20.5 9,13.5" style={{ fill: dark ? 'var(--logo)' : 'var(--logo-ink)' }} />
    </svg>
  );
}

const paths: Record<string, ReactNode> = {
  azure: <path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z" />,
  rules: (
    <>
      <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  hive: <path d="M12 2l8 4.5v9L12 20l-8-4.5v-9z" />,
  inbox: (
    <>
      <path d="M3 13l3-8h12l3 8v6H3z" />
      <path d="M3 13h5l1 3h6l1-3h5" />
    </>
  ),
  bees: (
    <>
      <ellipse cx="12" cy="14" rx="5" ry="6" />
      <path d="M7 12h10M7.5 16h9M9 6c-3-3-6-1-5 2s4 3 5 2M15 6c3-3 6-1 5 2s-4 3-5 2" />
    </>
  ),
  projects: <path d="M3 7h7l2 2h9v10H3z" />,
  history: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" />
    </>
  )
};

export function Icon({ name }: { name: string }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

export function Toasts({ toasts, onClose }: { toasts: Toast[]; onClose?: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.err ? ' err' : ''}`}>
          <span className="toast-text">{t.text}</span>
          {t.action && (
            <button
              className="toast-act"
              onClick={() => {
                t.action!.run();
                onClose?.(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          {onClose && (
            <button className="toast-x" aria-label="Close this message" onClick={() => onClose(t.id)}>
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <Portal>
      <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
          <div className="modal-head">
            <h2>{title}</h2>
            <button className="iconbtn" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
          {children}
        </div>
      </div>
    </Portal>
  );
}

/** Small Markdown reader for bee output: headings, lists, tables, code and bold. Text stays text. */
/** Inline Markdown: **bold**, *italic*, `code`, [links](https://…) and bare links. Never HTML. */
function inlineMd(s: string, k: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)<>]+|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*])|(?<![\w_])_[^_\s][^_\n]*_(?![\w_]))/g;
  let last = 0;
  let i = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push(s.slice(last, m.index));
    const t = m[0];
    const key = `${k}-${i++}`;
    if (t.startsWith('**')) out.push(<b key={key}>{t.slice(2, -2)}</b>);
    else if (t.startsWith('`')) out.push(<code key={key}>{t.slice(1, -1)}</code>);
    else if (t.startsWith('[')) {
      const mm = /^\[([^\]]+)\]\((.+)\)$/.exec(t)!;
      out.push(<ExtLink key={key} href={mm[2]} text={mm[1]} />);
    } else if (t.startsWith('http')) out.push(<ExtLink key={key} href={t} text={t} />);
    else out.push(<i key={key}>{t.slice(1, -1)}</i>);
    last = m.index! + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

function ExtLink({ href, text }: { href: string; text: string }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        void hive().openExternal(href);
      }}
    >
      {text}
    </a>
  );
}

/**
 * Bee answers as Markdown: headings, paragraphs, lists (also nested), tables (scroll inside their
 * own box), code blocks, quotes and rules. Text is never treated as HTML.
 */
export function Markdown({ text }: { text: string }) {
  const clean = text.replace(/```autohive-options[\s\S]*?```/g, '').replace(/\r\n?/g, '\n').trim();
  const lines = clean.split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  const isList = (l: string) => /^\s*([-*+]|\d+[.)])\s+/.test(l);
  const isTable = (l: string) => /^\s*\|.*\|\s*$/.test(l);
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(<pre key={`c${i}`}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)/.exec(l);
    if (h) {
      const level = Math.min(4, Math.max(3, h[1].length + 1));
      out.push(level === 3 ? <h3 key={`h${i}`}>{inlineMd(h[2], `h${i}`)}</h3> : <h4 key={`h${i}`}>{inlineMd(h[2], `h${i}`)}</h4>);
      i++;
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(l)) {
      out.push(<hr key={`r${i}`} />);
      i++;
      continue;
    }
    if (isTable(l)) {
      const rows: string[][] = [];
      while (i < lines.length && isTable(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|')));
        i++;
      }
      out.push(
        <div key={`t${i}`} className="table-wrap">
          <table>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{r.map((c, ci) => (ri === 0 ? <th key={ci}>{inlineMd(c, `t${i}${ri}${ci}`)}</th> : <td key={ci}>{inlineMd(c, `t${i}${ri}${ci}`)}</td>))}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    if (isList(l)) {
      const ordered = /^\s*\d+[.)]/.test(l);
      const items: { text: string; sub: boolean }[] = [];
      while (i < lines.length && (isList(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const cur = lines[i];
        if (isList(cur)) items.push({ text: cur.replace(/^\s*([-*+]|\d+[.)])\s+/, ''), sub: /^\s{2,}/.test(cur) });
        else items[items.length - 1].text += ' ' + cur.trim();
        i++;
      }
      const li = items.map((t, j) => (
        <li key={j} className={t.sub ? 'sub' : undefined}>
          {inlineMd(t.text, `l${i}${j}`)}
        </li>
      ));
      out.push(ordered ? <ol key={`o${i}`}>{li}</ol> : <ul key={`u${i}`}>{li}</ul>);
      continue;
    }
    if (/^\s*>/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(<blockquote key={`q${i}`}>{inlineMd(q.join(' '), `q${i}`)}</blockquote>);
      continue;
    }
    if (l.trim()) {
      // Lines of one paragraph stay together.
      const para: string[] = [l.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|\|)/.test(lines[i]) && !isList(lines[i])) para.push(lines[i++].trim());
      out.push(<p key={`p${i}`}>{inlineMd(para.join(' '), `p${i}`)}</p>);
      continue;
    }
    i++;
  }
  return <div className="md">{out}</div>;
}

/** Windows open above everything, outside the page they were opened from. */
export function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      {label}
      {children}
      {hint && <span className="small muted" style={{ fontWeight: 400 }}>{hint}</span>}
    </label>
  );
}

export const bytes = (n: number) => (n <= 0 ? '0 KB' : n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

export interface PendingFile {
  name: string;
  size: number;
  data: Uint8Array;
}

const MAX_FILE = 25 * 1024 * 1024;
const ACCEPT = 'image/*,.pdf,.docx,.md,.txt,.log,.csv,.json,.xml,.sql,.html,.yml,.yaml,.cs,.ts,.js,.config';

async function toPending(files: File[]): Promise<{ ok: PendingFile[]; tooBig: string[] }> {
  const ok: PendingFile[] = [];
  const tooBig: string[] = [];
  for (const f of files) {
    if (f.size > MAX_FILE) tooBig.push(f.name);
    else ok.push({ name: f.name || `pasted-${Date.now()}.png`, size: f.size, data: new Uint8Array(await f.arrayBuffer()) });
  }
  return { ok, tooBig };
}

/**
 * Add files to a task: a button, drag and drop, or paste a screenshot (Ctrl+V) into the box
 * this wraps. Photos, PDFs, Word, Markdown and text files.
 */
export function AttachArea({ files, onChange, children, compact }: { files: PendingFile[]; onChange: (f: PendingFile[]) => void; children?: ReactNode; compact?: boolean }) {
  const [over, setOver] = useState(false);
  const [msg, setMsg] = useState('');
  const add = async (list: File[]) => {
    if (!list.length) return;
    const { ok, tooBig } = await toPending(list);
    setMsg(tooBig.length ? `Too large (over 25 MB): ${tooBig.join(', ')}` : '');
    onChange([...files, ...ok].slice(0, 20));
  };
  return (
    <div
      className={`attach-area${over ? ' over' : ''}${compact ? ' compact' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void add([...e.dataTransfer.files]);
      }}
      onPaste={(e) => {
        const pasted = [...e.clipboardData.files];
        if (pasted.length) {
          e.preventDefault();
          void add(pasted.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `screenshot-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}-${i + 1}.png`, { type: f.type }))));
        }
      }}
    >
      {children}
      <div className={compact ? 'attach-mini' : 'row'} style={compact ? undefined : { gap: 8 }}>
        <label className={compact ? 'linkbtn small' : 'btn small'} style={{ cursor: 'pointer' }} title="Add files, drop them here, or paste a screenshot (Ctrl+V). Photos, PDF, Word, Markdown, text.">
          {compact ? '📎 Add files' : 'Add files…'}
          <input
            type="file"
            multiple
            accept={ACCEPT}
            style={{ display: 'none' }}
            onChange={(e) => {
              void add([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
        </label>
        {!compact && <span className="small muted">Or drop files here, or paste a screenshot (Ctrl+V). Photos, PDF, Word, Markdown, text.</span>}
      </div>
      {msg && <span className="small bad">{msg}</span>}
      {files.length > 0 && (
        <div className="tiles">
          {files.map((f, i) => (
            <PendingTile key={`${f.name}-${i}`} f={f} onRemove={() => onChange(files.filter((_, j) => j !== i))} />
          ))}
        </div>
      )}
    </div>
  );
}

function PendingTile({ f, onRemove }: { f: PendingFile; onRemove: () => void }) {
  const thumb = usePendingThumb(f);
  const [open, setOpen] = useState(false);
  return (
    <>
      <FileTile name={f.name} size={f.size} thumb={thumb} onOpen={() => setOpen(true)} onRemove={onRemove} />
      {open && <PreviewModal name={f.name} load={() => previewPending(f)} onClose={() => setOpen(false)} />}
    </>
  );
}

function SavedTile({ cellId, a, onOpen, onRemove }: { cellId: string; a: { name: string; file: string; size: number; from: string }; onOpen: (cellId: string, file: string) => void; onRemove?: (cellId: string, file: string) => void }) {
  const [thumb, setThumb] = useState<string>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (isImage(a.name) && a.size < 15_000_000) void hive().attachmentPreview(cellId, a.file).then((p) => setThumb(p.dataUrl)).catch(() => undefined);
  }, [cellId, a.file]);
  return (
    <>
      <FileTile name={a.name} size={a.size} thumb={thumb} sub={a.from === 'work item' ? 'work item' : undefined} onOpen={() => setOpen(true)} onRemove={onRemove ? () => onRemove(cellId, a.file) : undefined} />
      {open && <PreviewModal name={a.name} load={() => hive().attachmentPreview(cellId, a.file)} onClose={() => setOpen(false)} onOpenWindows={() => onOpen(cellId, a.file)} />}
    </>
  );
}

/** Files already attached to a task: click to preview one. */
export function AttachmentList({ cellId, items, onOpen, onRemove }: { cellId: string; items: { name: string; file: string; size: number; from: string }[]; onOpen: (cellId: string, file: string) => void; onRemove?: (cellId: string, file: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="tiles" aria-label="Attached files">
      {items.map((a) => (
        <SavedTile key={a.file} cellId={cellId} a={a} onOpen={onOpen} onRemove={onRemove} />
      ))}
    </div>
  );
}
