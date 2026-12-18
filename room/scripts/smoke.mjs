// Isolated end-to-end demo. Never reset a running room or use the API by accident.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const live = process.argv[2] === '--live';
if (process.argv.slice(2).length > Number(live)) throw new Error('Usage: node room/scripts/smoke.mjs [--live]');
const config = fileURLToPath(new URL('../../.env', import.meta.url));
if (live && existsSync(config)) process.loadEnvFile(config);
const sdk = !!process.env.DISPATCH_BUILD_KEY?.trim();
if (live && !sdk && !process.env.XAI_API_KEY?.trim()) throw new Error('Live smoke requires DISPATCH_BUILD_KEY or XAI_API_KEY');
const data = await mkdtemp(join(tmpdir(), 'dispatch-smoke-'));
const child = fork(new URL('../src/server.mjs', import.meta.url), [], {
  env: { ...process.env, MOCK: String(!live), ROOM_DATA_DIR: data, ROOM_HOST: '127.0.0.1', ROOM_PORT: '0' },
});
try {
  const [{ port }] = await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(() => { throw new Error('Room exited before startup'); }),
  ]);
  await smoke('http://127.0.0.1:' + port);
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  await rm(data, { recursive: true, force: true, maxRetries: 3 });
}

async function smoke(BASE) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const get = async () => (await fetch(`${BASE}/room/cafe`, { headers: { accept: 'application/json' } })).json();
  async function act(body) {
    const r = await fetch(`${BASE}/room/cafe/actions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${body.type}: ${r.status} ${j.error}`);
    return j;
  }
  async function until(fn, what, ms = 90000) {
    const t0 = Date.now();
    for (;;) {
      const s = await get();
      if (fn(s)) return s;
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
      await sleep(400);
    }
  }
  const ok = (cond, msg) => { if (!cond) throw new Error(`FAIL: ${msg}`); console.log(`  ✓ ${msg}`); };

  const url = BASE + '/room/cafe/actions';
  const json = { 'content-type': 'application/json' };
  for (const [body, headers, status] of [
    ['null', json, 400], ['[]', json, 400], ['{', json, 400], ['{}', {}, 415],
    ['{"type":"reset"}', { ...json, origin: 'https://other.invalid' }, 403],
    ['x'.repeat(20001), json, 413],
  ]) {
    const res = await fetch(url, { method: 'POST', headers, body });
    assert.equal(res.status, status);
  }
  assert.equal((await get()).current, 0);
  assert.equal((await fetch(BASE + '/room/constructor')).status, 404);
  assert.equal((await fetch(BASE + '/plain')).status, 200);
  assert.match((await fetch(BASE + '/room/cafe/v/0')).headers.get('content-security-policy'), /default-src 'none'/);
  console.log('  ✓ Fresh isolated room, protected version pages and invalid requests checked');
  if (live) {
    await act({ type: 'request', by: 'Lena', text: 'hi' });
    const greeted = await until((x) => !x.building, 'greeting');
    assert.equal(greeted.plannerReply?.kind, 'clarify', greeted.plannerReply?.text || 'No live greeting');
    assert.equal(greeted.plannerReply.source, sdk ? 'grok build' : 'grok');
    assert.equal(greeted.plan, null);
    assert.equal(greeted.current, 0);
    assert.equal(greeted.waitingOn, 'client');
    console.log('  ✓ Live greeting requested details without proposing edits');
  }
  console.log('1. client request');
  await act({ type: 'request', by: 'Lena', text: 'Open Sundays from 09:00 to 14:00 and add a Reserve a table button that takes visitors to our booking section.' });
  let s = await until((x) => !x.building, 'plan');
  assert.equal(s.plan?.status, 'proposed', s.plannerReply?.text || 'Missing proposal');
  assert.equal(s.plannerReply, null);
  ok(s.plan.tasks.length >= 2, `planner proposed ${s.plan.tasks.length} tasks (${s.plan.source})`);
  console.log('2. lead approves');
  await act({ type: 'approve_plan', by: 'Raj', reviewer: 'Lena', seenVersion: 0 });
  s = await until((x) => !x.building && (x.current === 1 || x.plan?.status === 'failed'), 'v1');
  ok(s.current === 1, 'v1 built');
  ok(Object.values(s.versions[1].checks).every((v) => v === 'pass'), `v1 checks all pass: ${JSON.stringify(s.versions[1].checks)}`);
  console.log('3. client comments on v1, lead dispatches');
  await act({ type: 'comment', by: 'Lena', version: 1, section: 'hours', row: 'Sunday', text: 'Close at 16:00 instead.' });
  s = await get();
  await act({ type: 'dispatch_comment', by: 'Raj', commentId: s.comments[0].id, seenVersion: 1 });
  s = await until((x) => !x.building && (x.current === 2 || x.plan?.status === 'failed'), 'v2', 120000);
  ok(s.current === 2, 'v2 built');
  const v2 = s.versions[2].checks;
  ok(Object.values(v2).every((v) => v === 'pass'), `v2 checks all pass: ${JSON.stringify(v2)}`);
  const sup = s.checks.find((c) => c.supersedes);
  ok(sup && sup.change?.to?.includes('16:00'), `new check ${sup?.id} supersedes ${sup?.supersedes}: ${sup?.change?.from} → ${sup?.change?.to}`);
  ok(s.comments[0].status === 'resolved' && s.comments[0].resolvedIn === 2, 'comment resolved in v2');
  const stale = await fetch(url, { method: 'POST', headers: json,
    body: JSON.stringify({ type: 'approve_version', by: 'Lena', version: 1, seenVersion: 1 }),
  });
  assert.equal(stale.status, 409);
  const refreshed = (await stale.json()).room;
  assert.equal(refreshed.current, 2);
  assert.deepEqual(refreshed.approvals, []);
  console.log('  ✓ v1 approval rejected with 409 and a fresh v2 snapshot');
  console.log('4. client approves v2');
  s = await act({ type: 'approve_version', by: 'Lena', version: 2, seenVersion: 2 });
  ok(s.approvals.at(-1)?.version === 2, 'Approved v2');
  const html = await (await fetch(`${BASE}/room/cafe/v/2`)).text();
  ok(/Sunday<\/th><td>[^<]*16:00/.test(html.replace(/\s+/g, '')) || /Sunday[\s\S]{0,40}16:00/.test(html), 'v2 HTML shows Sunday closing at 16:00');
  ok(/href\s*=\s*["']#booking["']/.test(html), 'v2 HTML keeps the booking link');
  const sources = s.activity.filter((ev) => ev.source && (ev.agent !== 'Planner' || ev.text.startsWith('Proposed '))).map((ev) => [ev.agent, ev.source]);
  console.log('Agent sources', sources);
  for (const agent of ['Planner', 'Builder']) {
    assert.equal(sources.filter(([name]) => name === agent).length, 2);
  }
  const expectedSource = !live ? 'offline template' : sdk ? 'grok build' : 'grok';
  if (!sources.every(([, source]) => source === expectedSource)) {
    for (const event of s.activity.filter((ev) => ev.agent === 'System' && ev.tone === 'bad')) console.error(event.text);
    throw new Error('Unexpected agent fallback');
  }
  console.log('\nAll demo steps passed.');
}
