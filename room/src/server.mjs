// Beespatch room server: node:http only, no dependencies.
// Run from the repo root:  node room/src/server.mjs   →  http://localhost:8787
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { MAX_UPLOAD, UploadError, storeUpload, uploadFile, uploadMime } from './uploads.mjs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const WEB = join(HERE, '..', 'web');
const DIST = join(HERE, '..', '..', 'frontend', 'dist');          // React build, if present
const PUBLIC = join(HERE, '..', '..', 'frontend', 'public');      // café photos in dev, before a build
const hasDist = () => existsSync(join(DIST, 'index.html'));
if (existsSync(join(ROOT, '.env')) && typeof process.loadEnvFile === 'function') process.loadEnvFile(join(ROOT, '.env'));

const { Room, HttpError } = await import('./room.mjs');
const { isMock, modelName } = await import('./llm.mjs');

const PORT = Number(process.env.ROOM_PORT || 8787);
const HOST = process.env.ROOM_HOST || '127.0.0.1';
const ALLOWED_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173', `http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json' };

const rooms = { cafe: new Room('cafe', process.env.ROOM_DATA_DIR || undefined) };

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string';
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': isJson ? 'application/json' : 'text/plain; charset=utf-8', ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function readBody(req, limit) {
  const tooLarge = () => new HttpError(413, limit === MAX_UPLOAD ? 'Each file must be at most 25 MiB.' : 'Body too large');
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Expected application/json');
  }
  const bytes = await readBody(req, 20000);
  let body;
  try { body = JSON.parse(bytes.toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.type !== 'string') {
    throw new HttpError(400, 'Expected a room action');
  }
  return body;
}

// Single byte ranges are sufficient for video scrubbing, including open ends and suffixes.
function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

async function serveUpload(req, res, room, id, cors) {
  const upload = uploadFile(room.dir, id);
  if (!upload) return send(res, 404, 'No such upload', cors);
  const { item, file } = upload;
  const { name, kind, mime, size } = item;
  const headers = {
    ...cors, 'content-type': mime, 'cache-control': 'private, no-store',
    'cross-origin-resource-policy': 'same-origin',
    'content-security-policy': "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'",
    'content-disposition': (kind === 'file' ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(name),
  };
  let range;
  if (kind === 'video') {
    headers['accept-ranges'] = 'bytes';
    if (req.headers.range) {
      range = byteRange(req.headers.range, size);
      if (!range) return send(res, 416, '', { ...cors, 'content-range': 'bytes */' + size });
      headers['content-range'] = 'bytes ' + range.start + '-' + range.end + '/' + size;
    }
  }
  headers['content-length'] = range ? range.end - range.start + 1 : size;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file, range), res);
}

function serveFile(res, file, base = WEB, cache = 'no-store') {
  const full = normalize(join(base, file));
  if (!full.startsWith(base + sep) || !statSync(full, { throwIfNoEntry: false })?.isFile()) return send(res, 404, 'Not found');
  res.writeHead(200, { 'content-type': TYPES[extname(full)] || 'application/octet-stream', 'cache-control': cache });
  res.end(readFileSync(full));
}

/** The app page: the React build when it exists, otherwise the plain UI. */
const serveApp = (res) => (hasDist() ? serveFile(res, 'index.html', DIST) : serveFile(res, 'index.html'));

export async function handleRequest(req, res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'SAMEORIGIN');
  const origin = req.headers.origin;
  const cors = origin && ALLOWED_ORIGINS.has(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : {};
  if (req.method === 'OPTIONS') return send(res, 204, '', { ...cors, 'access-control-allow-methods': 'GET,HEAD,POST', 'access-control-allow-headers': 'content-type,range' });
  try {
    const url = URL.canParse(req.url, 'http://localhost') && new URL(req.url, 'http://localhost');
    if (!url) return send(res, 400, 'Invalid URL');
    const p = url.pathname;
    if (p === '/' ) { res.writeHead(302, { location: '/room/cafe?as=lead' }); return res.end(); }
    if (p === '/health') return send(res, 200, { ok: true, model: isMock() ? 'offline template' : modelName() }, cors);
    if (p === '/app.js' || p === '/style.css') return serveFile(res, p.slice(1));
    if (p === '/plain') return serveFile(res, 'index.html');                                   // fallback UI, always available
    if (p.startsWith('/assets/') && hasDist()) return serveFile(res, p.slice(1), DIST, 'public, max-age=31536000, immutable');
    if (p.startsWith('/images/')) {
      const img = p.slice(1);
      if (hasDist() && existsSync(join(DIST, img))) return serveFile(res, img, DIST, 'public, max-age=3600');
      return serveFile(res, img, PUBLIC, 'public, max-age=3600');
    }
    if (p === '/favicon.svg') return hasDist() && existsSync(join(DIST, 'favicon.svg')) ? serveFile(res, 'favicon.svg', DIST) : serveFile(res, 'favicon.svg');

    const m = p.match(/^\/room\/([a-z0-9-]+)(\/.*)?$/);
    if (!m) return send(res, 404, 'Not found');
    const room = Object.hasOwn(rooms, m[1]) && rooms[m[1]];
    if (!room) return send(res, 404, { error: 'Unknown room' }, cors);
    const rest = m[2] || '';
    const upload = rest.match(/^\/uploads\/([0-9a-f]{32})$/);
    if (req.method === 'POST' || upload) {
      const local = origin && (ALLOWED_ORIGINS.has(origin) || ['http://', 'https://'].some((scheme) => origin === scheme + req.headers.host));
      if (!local && (origin || req.headers['sec-fetch-site'] === 'cross-site')) {
        return send(res, 403, { error: 'Open the room on this server before accessing this resource.' });
      }
    }
    if (upload && ['GET', 'HEAD'].includes(req.method)) return await serveUpload(req, res, room, upload[1], cors);
    if (rest === '/uploads' && req.method === 'POST') {
      const started = room.state;
      const mime = uploadMime(req.headers['content-type']);
      const bytes = await readBody(req, MAX_UPLOAD);
      if (started !== room.state) throw new HttpError(409, 'The room was reset. Select your file again.');
      return send(res, 201, storeUpload(room.dir, url.searchParams.get('name'), mime, bytes), cors);
    }
    if (rest === '/generate' && req.method === 'POST') {
      const action = await readJson(req);
      if (action.type !== 'generate' || typeof action.text !== 'string' || !action.text.trim()) {
        throw new HttpError(400, 'Describe the illustration to generate.');
      }
      const result = await room.generate({ type: 'generate', text: action.text });
      return send(res, 200, result, cors);
    }

    if (rest === '' && req.method === 'GET') {
      if ((req.headers.accept || '').includes('text/html')) return serveApp(res);
      return send(res, 200, room.snapshot(), cors);
    }
    if (rest === '/events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...cors });
      const push = (state) => res.write(`event: room\ndata: ${JSON.stringify(state)}\n\n`);
      push(room.snapshot());
      const off = room.onChange(push);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { off(); clearInterval(ping); });
      return;
    }
    const v = rest.match(/^\/v\/(\d+)$/);
    if (v && req.method === 'GET') {
      const n = Number(v[1]);
      if (!room.state.versions.some((x) => x.n === n)) return send(res, 404, 'No such version');
      // Agent-written HTML is shown with scripts off, even outside the sandboxed iframe.
      return send(res, 200, room.html(n), {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data: 'self'; media-src 'self'; form-action 'none'; base-uri 'none'",
        'cache-control': 'no-store',
      });
    }
    if (rest === '/actions' && req.method === 'POST') {
      const action = await readJson(req);
      await room.act(action);
      return send(res, 200, room.snapshot(), cors);
    }
    return send(res, 404, 'Not found');
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy();
    const status = e instanceof HttpError || e instanceof UploadError ? e.status : 500;
    if (status === 500) return send(res, 500, { error: 'Room unavailable. Check storage and retry.' }, cors);
    return send(res, status, { error: e.message, room: e.room ?? null }, cors);
  }
}

const server = createServer(handleRequest);
server.listen(PORT, HOST, () => {
  const port = server.address().port;
  process.send?.({ port });
  console.log(`Beespatch room on http://localhost:${port}  (${isMock() ? 'offline template, set DISPATCH_BUILD_KEY or XAI_API_KEY for live agents' : modelName()})`);
  console.log(`  Client: http://localhost:${port}/room/cafe?as=client`);
  console.log(`  Lead:   http://localhost:${port}/room/cafe?as=lead`);
  console.log(`  UI:     ${hasDist() ? 'React build (frontend/dist)' : 'plain UI (room/web)'} · plain UI always at /plain`);
  if (HOST === '0.0.0.0') for (const nets of Object.values(networkInterfaces())) for (const n of nets || [])
    if (n.family === 'IPv4' && !n.internal) console.log(`  LAN:    http://${n.address}:${port}/room/cafe?as=client`);
});
