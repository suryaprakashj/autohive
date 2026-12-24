import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { Attachment } from '../shared/types';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export function kindOf(name: string): Attachment['kind'] {
  const ext = path.extname(name).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (['.docx', '.doc', '.xlsx', '.pptx'].includes(ext)) return 'office';
  if (['.md', '.txt', '.log', '.csv', '.json', '.xml', '.sql', '.html', '.yml', '.yaml', '.cs', '.ts', '.js', '.config'].includes(ext)) return 'text';
  return 'other';
}

/** A file name that is safe on Windows and does not clash with files already there. */
export function safeName(dir: string, name: string): string {
  // Treat both / and \ as folder separators, whatever system this runs on.
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length) || 'file';
  let candidate = base;
  for (let i = 2; fs.existsSync(path.join(dir, candidate)); i++) candidate = `${stem} (${i})${ext}`;
  return candidate;
}

/** Read one file out of a .zip (an Office document is a zip of XML files). */
export function readZipEntry(zip: Buffer, entryName: string): Buffer | null {
  // End of central directory: the last record, signature 0x06054b50.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(p + 10);
    const compSize = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const localOffset = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === entryName) {
      const lNameLen = zip.readUInt16LE(localOffset + 26);
      const lExtraLen = zip.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const data = zip.subarray(start, start + compSize);
      return method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/** The text of a Word document, paragraph by paragraph. Claude Code cannot open .docx files itself. */
export function docxText(file: Buffer): string | null {
  const xml = readZipEntry(file, 'word/document.xml');
  if (!xml) return null;
  return xml
    .toString('utf8')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Save a file into the task's attachments folder; a Word document also gets a .txt copy of its text. */
export function saveAttachment(dir: string, name: string, data: Buffer, from: Attachment['from']): Attachment {
  if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`${name} is larger than 25 MB.`);
  fs.mkdirSync(dir, { recursive: true });
  const file = safeName(dir, name);
  fs.writeFileSync(path.join(dir, file), data);
  const a: Attachment = { name: name.split(/[\\/]/).pop() || file, file, size: data.length, kind: kindOf(file), from, at: new Date().toISOString() };
  if (path.extname(file).toLowerCase() === '.docx') {
    const text = docxText(data);
    if (text) {
      a.textFile = safeName(dir, `${file}.txt`);
      fs.writeFileSync(path.join(dir, a.textFile), text);
    }
  }
  return a;
}
