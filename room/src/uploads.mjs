// Local, room-scoped blobs. Neither client filenames nor model output become paths.
import { randomBytes } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { redact } from './redact.mjs';
import { findInstructions } from './untrusted.mjs';

export const MAX_UPLOAD = 25 * 1024 * 1024;
const ROOM_QUOTA = 100 * 1024 * 1024;
const MAX_FILES = 100;
const ID = /^[0-9a-f]{32}$/;
const BLOB = /^[0-9a-f]{32}\.bin$/;
const SVG = 'image/svg+xml';
const formats = {
  'image/jpeg': ['image', 'jpg'],
  'image/png': ['image', 'png'],
  'image/webp': ['image', 'webp'],
  'video/mp4': ['video', 'mp4'],
  'video/webm': ['video', 'webm'],
  'application/pdf': ['file', 'pdf'],
  'text/plain': ['file', 'txt'],
  [SVG]: ['image', 'svg'],
};

export class UploadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function uploadMime(value) {
  const mime = String(value || '').split(';')[0].trim().toLowerCase();
  if (mime === SVG || !Object.hasOwn(formats, mime)) {
    throw new UploadError(415, 'Choose a JPEG, PNG, WebP, MP4, WebM, PDF or plain text file.');
  }
  return mime;
}

function matches(bytes, mime) {
  const at = (offset, marker) => bytes.toString('latin1', offset, offset + marker.length) === marker;
  switch (mime) {
    case 'image/png':
      return at(0, '\x89PNG\r\n\x1a\n') && at(12, 'IHDR') && at(bytes.length - 8, 'IEND');
    case 'image/jpeg':
      return at(0, '\xff\xd8\xff') && bytes.lastIndexOf('\xff\xd9', 'latin1') >= 2;
    case 'image/webp':
      return bytes.length >= 20 && at(0, 'RIFF') && bytes.readUInt32LE(4) + 8 === bytes.length &&
        at(8, 'WEBP') && ['VP8 ', 'VP8L', 'VP8X'].some((tag) => at(12, tag));
    case 'video/mp4':
      return bytes.length >= 16 && at(4, 'ftyp') && bytes.readUInt32BE(0) >= 16 && bytes.readUInt32BE(0) <= bytes.length &&
        /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(bytes.toString('latin1', 8, 12));
    case 'video/webm':
      return at(0, '\x1a\x45\xdf\xa3') && bytes.subarray(0, 4096).includes('webm');
    case 'application/pdf':
      return at(0, '%PDF-') && bytes.subarray(-1024).includes('%%EOF');
    case 'text/plain':
      return isUtf8(bytes) && !bytes.includes(0);
    default: return false;
  }
}

function displayName(name, mime) {
  const raw = basename(String(name || '').normalize('NFKC').replaceAll('\\', '/'));
  const clean = redact(raw).replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} ()_-]/gu, '_').trim();
  const stem = [...clean].slice(0, 88).join('').trim();
  const safe = !stem || findInstructions(stem).length || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? 'Attachment' : stem;
  return safe + '.' + formats[mime][1];
}

function directory(roomDir, create = false) {
  const dir = join(roomDir, 'uploads');
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new UploadError(409, 'Upload storage is unavailable.');
  return dir;
}

function record(id, name, mime, size) {
  return { id, name, kind: formats[mime][0], mime, size, url: '/room/cafe/uploads/' + id,
    ...(mime === SVG ? { generated: true } : {}) };
}

function save(roomDir, name, mime, bytes) {
  const dir = directory(roomDir, true);
  const files = readdirSync(dir).filter((file) => BLOB.test(file));
  const size = files.reduce((total, file) => total + lstatSync(join(dir, file)).size, 0);
  if (files.length >= MAX_FILES || size + bytes.length > ROOM_QUOTA) {
    throw new UploadError(413, 'This room has reached its limit of 100 files or 100 MiB.');
  }
  const id = randomBytes(16).toString('hex');
  const item = record(id, displayName(name, mime), mime, bytes.length);
  const file = join(dir, id + '.bin');
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  try {
    writeFileSync(join(dir, id + '.json'), JSON.stringify(item), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    unlinkSync(file);
    throw error;
  }
  return item;
}

export function storeUpload(roomDir, name, type, bytes) {
  const mime = uploadMime(type);
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new UploadError(400, 'Choose a non-empty file.');
  if (bytes.length > MAX_UPLOAD) throw new UploadError(413, 'Each file must be at most 25 MiB.');
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!matches(data, mime)) throw new UploadError(415, 'The file does not match its media type.');
  return save(roomDir, name, mime, data);
}

// Only the internal geometric renderer may produce SVG. Never accept SVG via POST /uploads.
export function storeIllustration(roomDir, svg) {
  if (typeof svg !== 'string' || Buffer.byteLength(svg) > 1024 * 1024 ||
      !/^<svg\b[^<>]*>\s*(?:<(?:rect|ellipse|path|polygon)\b[^<>]*\/>\s*)+<\/svg>$/.test(svg.trim())) {
    throw new UploadError(400, 'Invalid generated illustration.');
  }
  const withoutAttrs = svg.replace(/\s+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '')
    .replace(/\s+(?:viewBox|width|height|x|y|cx|cy|rx|ry|d|points|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|opacity|fill-opacity)="[#a-z0-9., +%-]+"/gi, '');
  if (!/^<svg>\s*(?:<(?:rect|ellipse|path|polygon)\/>\s*)+<\/svg>$/.test(withoutAttrs.trim())) {
    throw new UploadError(400, 'Invalid generated illustration.');
  }
  return save(roomDir, 'Grok illustration.svg', SVG, Buffer.from(svg));
}

export function uploadFile(roomDir, id) {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  try {
    const dir = directory(roomDir);
    if (!dir) return null;
    const meta = join(dir, id + '.json');
    const file = join(dir, id + '.bin');
    const info = lstatSync(meta), blob = lstatSync(file);
    if (!info.isFile() || !blob.isFile() || info.nlink !== 1 || blob.nlink !== 1 ||
        info.size > 4096 || blob.size < 1 || blob.size > MAX_UPLOAD) return null;
    const data = JSON.parse(readFileSync(meta, 'utf8'));
    if (data.id !== id || data.size !== blob.size || typeof data.mime !== 'string' || !Object.hasOwn(formats, data.mime) ||
        (data.mime === SVG && data.generated !== true)) return null;
    return { file, item: record(id, displayName(data.name, data.mime), data.mime, blob.size) };
  } catch { return null; }
}

export function getUpload(roomDir, id) {
  return uploadFile(roomDir, id)?.item ?? null;
}

export function clearUploads(roomDir) {
  const dir = directory(roomDir);
  if (!dir) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && /^[0-9a-f]{32}\.(?:bin|json)$/.test(entry.name)) unlinkSync(join(dir, entry.name));
  }
}
