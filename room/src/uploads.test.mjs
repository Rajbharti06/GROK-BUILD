import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { clearUploads, getUpload, MAX_UPLOAD, storeIllustration, storeUpload, uploadFile } from './uploads.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
// Small container headers for signature and byte-range tests. Playback is a browser concern.
const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 700"><rect width="1200" height="700" fill="#019279"/></svg>';

function fixture(t) {
  const parent = resolve(tmpdir());
  const dir = mkdtempSync(join(parent, 'dispatch-uploads-'));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), parent);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return dir;
}

test('attachments use private, room-local IDs and only sanitized display names', (t) => {
  const dir = fixture(t);
  const a = storeUpload(dir, '../Folder\\photo\r\n".html', 'image/png', png);
  const b = storeUpload(dir, 'Café photo.png', 'image/png', png);
  assert.match(a.id, /^[a-f0-9]{32}$/);
  assert.notEqual(a.id, b.id);
  assert.doesNotMatch(a.name, /[\\/"\r\n]|html/);
  assert.equal(b.name, 'Café photo.png');
  assert.equal(b.url, '/room/cafe/uploads/' + b.id);
  assert.equal(b.size, png.length);
  assert.deepEqual(getUpload(dir, b.id), b);
  assert.deepEqual(readFileSync(uploadFile(dir, a.id).file), png);
  assert.equal(getUpload(join(dir, 'other-room'), a.id), null);
  for (const id of ['../room.json', b.id + '.bin', 'A'.repeat(32), null]) assert.equal(getUpload(dir, id), null);
  const masked = storeUpload(dir, 'Bearer ' + 'Q'.repeat(22) + '.txt', 'text/plain; charset=utf-8', Buffer.from('notes'));
  assert.doesNotMatch(masked.name, /QQQQQ/);
  truncateSync(uploadFile(dir, a.id).file, 1);
  assert.equal(getUpload(dir, a.id), null);
  writeFileSync(join(dir, 'uploads', 'other.txt'), 'preserve');
  clearUploads(dir);
  assert.equal(getUpload(dir, b.id), null);
  assert.equal(readFileSync(join(dir, 'uploads', 'other.txt'), 'utf8'), 'preserve');
});

test('JPEG, PNG, WebP, MP4, WebM, PDF and UTF-8 use explicit formats and reject mismatched signatures', (t) => {
  const dir = fixture(t);
  const samples = [
    ['image/jpeg', 'image', Buffer.from('ffd8ffe000104a46494600ffd9', 'hex')],
    ['image/png', 'image', png],
    ['image/webp', 'image', Buffer.from('RIFF\x0c\0\0\0WEBPVP8L\0\0\0\0', 'latin1')],
    ['video/mp4', 'video', mp4],
    ['video/webm', 'video', Buffer.from('1a45dfa34282847765626d', 'hex')],
    ['application/pdf', 'file', Buffer.from('%PDF-1.6\n%%EOF')],
    ['text/plain', 'file', Buffer.from('Café menu')],
  ];
  for (const [mime, kind, bytes] of samples) {
    const item = storeUpload(dir, 'file', mime, bytes);
    assert.equal(item.kind, kind);
    assert.equal(item.mime, mime);
    assert.throws(() => storeUpload(dir, 'bad', mime, Buffer.from([0, 255, 0])), { status: 415 });
  }
  assert.throws(() => storeUpload(dir, 'bad', 'image/png', Buffer.alloc(0)), { status: 400 });
  assert.throws(() => storeUpload(dir, 'bad', 'text/html', Buffer.from('<script>')), { status: 415 });
  assert.throws(() => storeUpload(dir, 'file', 'video/mp4', Buffer.alloc(MAX_UPLOAD + 1)), { status: 413 });
});

test('internal illustrations allow geometric shapes only, and SVG uploads are refused', (t) => {
  const dir = fixture(t);
  const art = storeIllustration(dir, svg);
  assert.equal(art.generated, true);
  assert.equal(art.name, 'Grok illustration.svg');
  assert.equal(art.mime, 'image/svg+xml');
  assert.deepEqual(getUpload(dir, art.id), art);
  assert.throws(() => storeUpload(dir, 'example.svg', 'image/svg+xml', Buffer.from(svg)), { status: 415 });
  for (const bad of [svg.replace('<rect', '<rect onclick="alert(1)"'), svg.replace('#019279', 'url(https://outside.invalid)'),
    svg.replace('</svg>', '<script>bad()</script></svg>')]) assert.throws(() => storeIllustration(dir, bad), { status: 400 });
});

test('the aggregate room quota applies to new attachments and generated art, and a reset reclaims it', (t) => {
  const dir = fixture(t);
  for (let i = 0; i < 4; i++) {
    const item = storeUpload(dir, 'photo.png', 'image/png', png);
    truncateSync(uploadFile(dir, item.id).file, MAX_UPLOAD);
  }
  assert.throws(() => storeUpload(dir, 'photo.png', 'image/png', png), { status: 413 });
  assert.throws(() => storeIllustration(dir, svg), { status: 413 });
  clearUploads(dir);
  assert.equal(storeIllustration(dir, svg).kind, 'image');
});

test('isolated HTTP uploads, video seeking, forced downloads, origin and generation checks', async (t) => {
  const dir = fixture(t);
  // Start only an ephemeral loopback server without a real .env or provider.
  const source = (module) => JSON.stringify(new URL(module, import.meta.url).href);
  const code = [
    'process.loadEnvFile = undefined;',
    'const {Room} = await import(' + source('./room.mjs') + ');',
    'const {storeIllustration} = await import(' + source('./uploads.mjs') + ');',
    'Room.prototype.generate = async function(action) { if (action.text !== "draw") throw Error(); return storeIllustration(this.dir, ' + JSON.stringify(svg) + '); };',
    'await import(' + source('./server.mjs') + ');',
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=module', '--eval', code], {
    env: { MOCK: 'true', ROOM_DATA_DIR: dir, ROOM_HOST: '127.0.0.1', ROOM_PORT: '0' },
    windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  try {
    const [{ port }] = await Promise.race([
      once(child, 'message'), once(child, 'exit').then(() => { throw Error('Test room exited before startup'); }),
    ]);
    const root = 'http://127.0.0.1:' + port;
    const room = root + '/room/cafe';
    const post = (path, type, body, origin = root) => fetch(room + path, { method: 'POST', headers: { 'content-type': type, origin }, body });
    const outside = 'https://other.invalid';
    assert.equal((await post('/uploads', 'image/png', png, outside)).status, 403);
    assert.equal((await post('/uploads', 'image/svg+xml', svg)).status, 415);
    assert.equal((await post('/uploads', 'video/mp4', png)).status, 415);
    const photo = await (await post('/uploads?name=flora.png', 'image/png', png)).json();
    const image = await fetch(root + photo.url);
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    assert.equal((await fetch(root + photo.url, { headers: { origin: outside } })).status, 403);
    const response = await post('/uploads?name=demo.mp4', 'video/mp4', mp4);
    assert.equal(response.status, 201);
    const video = await response.json();
    const head = await fetch(root + video.url, { method: 'HEAD' });
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
    assert.equal(Number(head.headers.get('content-length')), mp4.length);
    for (const [range, from, to] of [['bytes=0-1', 0, 1], ['bytes=6-', 6, 23], ['bytes=-4', 20, 23], ['bytes=20-90', 20, 23]]) {
      const part = await fetch(root + video.url, { headers: { range } });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get('content-range'), 'bytes ' + from + '-' + to + '/24');
      assert.deepEqual(Buffer.from(await part.arrayBuffer()), mp4.subarray(from, to + 1));
    }
    for (const range of ['bytes=24-', 'bytes=3-2', 'bytes=-0', 'bytes=1-2,4-7']) {
      assert.equal((await fetch(root + video.url, { headers: { range } })).status, 416);
    }
    const notes = await (await post('/uploads?name=menu.txt', 'text/plain', 'notes')).json();
    const doc = await fetch(root + notes.url);
    assert.match(doc.headers.get('content-disposition'), /^attachment/);
    assert.match(doc.headers.get('content-security-policy'), /sandbox/);
    const csp = (await fetch(room + '/v/0')).headers.get('content-security-policy');
    assert.match(csp, /media-src 'self'/);
    const json = 'application/json';
    const generate = JSON.stringify({ type: 'generate', text: 'draw' });
    assert.equal((await post('/generate', json, generate, outside)).status, 403);
    assert.equal((await post('/generate', 'text/plain', generate)).status, 415);
    assert.equal((await post('/generate', json, '{"type":"reset"}')).status, 400);
    const art = await (await post('/generate', json, generate)).json();
    assert.equal(art.generated, true);
    const illustration = await fetch(root + art.url);
    assert.match(illustration.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(await illustration.text(), svg);
    const reset = await post('/actions', json, JSON.stringify({ type: 'reset', seenVersion: 0 }));
    assert.equal(reset.status, 200);
    assert.equal((await fetch(root + video.url)).status, 404);
    assert.equal((await fetch(root + art.url)).status, 404);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  }
});
