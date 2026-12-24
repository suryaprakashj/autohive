import { useEffect, useMemo, useState } from 'react';
import type { FilePreview } from '../shared/types';
import { hive } from './api';
import { bytes, Markdown, Portal } from './components';

const ext = (name: string) => (name.split('.').pop() ?? '').toLowerCase();
export const isImage = (name: string) => ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext(name));

/** A data URL as a blob URL (the PDF viewer only opens blob URLs). */
function blobUrl(dataUrl: string): string {
  const [head, b64] = dataUrl.split(',');
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? 'application/octet-stream';
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([arr], { type: mime }));
}

/** A big view of a file: the picture, the PDF in a viewer, Markdown formatted, or the text. */
export function PreviewModal({ load, name, onClose, onOpenWindows }: { load: () => Promise<FilePreview>; name: string; onClose: () => void; onOpenWindows?: () => void }) {
  const [p, setP] = useState<FilePreview | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    load()
      .then(setP)
      .catch((e) => setErr((e as Error).message));
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const pdf = useMemo(() => (p?.kind === 'pdf' && p.dataUrl ? blobUrl(p.dataUrl) : ''), [p]);
  useEffect(() => () => void (pdf && URL.revokeObjectURL(pdf)), [pdf]);
  return (
    <Portal>
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal preview" role="dialog" aria-modal="true" aria-label={`Preview of ${name}`}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
          <h2 className="preview-name" title={name}>{name}</h2>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            {onOpenWindows && (
              <button className="btn small" onClick={onOpenWindows}>
                Open with Windows
              </button>
            )}
            <button className="btn small" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        {p?.note && <p className="small muted">{p.note}</p>}
        <div className="preview-body">
          {err && <p className="bad">{err}</p>}
          {!p && !err && <p className="muted">Loading…</p>}
          {p?.kind === 'image' && <img src={p.dataUrl} alt={name} />}
          {p?.kind === 'pdf' && pdf && <iframe src={pdf} title={name} />}
          {p?.kind === 'markdown' && (
            <div className="preview-doc">
              <Markdown text={p.text ?? ''} />
            </div>
          )}
          {p?.kind === 'text' && <pre className="preview-text">{p.text}</pre>}
          {p?.kind === 'none' && <p className="muted">{p.note ?? 'No preview for this kind of file.'}</p>}
        </div>
      </div>
    </div>
    </Portal>
  );
}

const LABEL: Record<string, string> = { pdf: 'PDF', docx: 'Word', doc: 'Word', md: 'MD', txt: 'Text', log: 'Log', sql: 'SQL', cs: 'C#', json: 'JSON', xml: 'XML', csv: 'CSV', xlsx: 'Excel' };

/** One attached file as a tile: a thumbnail for pictures, a labelled card for the rest. Click to preview. */
export function FileTile({ name, size, thumb, sub, onOpen, onRemove }: { name: string; size: number; thumb?: string; sub?: string; onOpen: () => void; onRemove?: () => void }) {
  const e = ext(name);
  return (
    <span className="file-tile">
      <button className="file-tile-main" onClick={onOpen} title={`Preview ${name}`}>
        {thumb ? <img src={thumb} alt="" /> : <span className={`file-badge f-${e}`}>{LABEL[e] ?? (e.toUpperCase() || 'FILE')}</span>}
        <span className="file-tile-text">
          <b>{name}</b>
          <span className="muted">
            {bytes(size)}
            {sub ? ` · ${sub}` : ''}
          </span>
        </span>
      </button>
      {onRemove && (
        <button className="file-tile-x" aria-label={`Remove ${name}`} onClick={onRemove}>
          ×
        </button>
      )}
    </span>
  );
}

/** A preview of a file that is not saved yet (in the New cell window), made in the window itself where possible. */
export function previewPending(f: { name: string; data: Uint8Array }): Promise<FilePreview> {
  const e = ext(f.name);
  if (e === 'docx') return hive().previewFile(f.name, f.data);
  const toDataUrl = (mime: string) =>
    new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.readAsDataURL(new Blob([f.data as Uint8Array<ArrayBuffer>], { type: mime }));
    });
  if (isImage(f.name)) return toDataUrl(`image/${e === 'jpg' ? 'jpeg' : e}`).then((dataUrl) => ({ kind: 'image', name: f.name, dataUrl }));
  if (e === 'pdf') return toDataUrl('application/pdf').then((dataUrl) => ({ kind: 'pdf', name: f.name, dataUrl }));
  const text = new TextDecoder().decode(f.data.slice(0, 500_000));
  if (e === 'md' || e === 'markdown') return Promise.resolve({ kind: 'markdown', name: f.name, text });
  if (!f.data.slice(0, 8000).includes(0)) return Promise.resolve({ kind: 'text', name: f.name, text });
  return Promise.resolve({ kind: 'none', name: f.name, note: 'No preview for this kind of file.' });
}

/** Thumbnail URL for a file not saved yet. */
export function usePendingThumb(f: { name: string; data: Uint8Array }): string | undefined {
  const url = useMemo(() => (isImage(f.name) ? URL.createObjectURL(new Blob([f.data as Uint8Array<ArrayBuffer>])) : undefined), [f]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return url;
}
