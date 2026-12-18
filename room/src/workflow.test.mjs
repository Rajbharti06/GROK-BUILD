// Exercise the real workflow, including persistence. No developer data, server or network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { getSection } from './html.mjs';
import { Room } from './room.mjs';

process.env.MOCK = 'true';
process.env.DISPATCH_BUILD_KEY = '';
const brief = 'Open Sundays from 09:00 to 14:00 and add a Reserve a table button';
const conflict = { status: 409 };

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-workflow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new Room('cafe', dir);
}

async function act(room, action) {
  await room.act({ seenVersion: room.state.current, seenPlan: room.state.plan?.at, ...action });
  for (let i = 0; room.state.building && i < 100; i++) await setImmediate();
  assert.equal(room.state.building, false, action.type + ' did not finish');
}

async function build(room, text = brief) {
  const n = room.state.current;
  await act(room, { type: 'request', text });
  await act(room, { type: 'approve_plan' });
  assert.equal(room.state.current, n + 1);
}

test('missing and non-numeric seenVersion values never count as v0', async (t) => {
  const room = fresh(t);
  await act(room, { type: 'request', text: brief });
  await act(room, { type: 'comment', version: 0, text: brief });
  const before = room.snapshot();
  for (const seenVersion of [undefined, null, '', false, []]) {
    await assert.rejects(room.act({ type: 'approve_plan', seenVersion }), conflict);
    await assert.rejects(room.act({ type: 'dispatch_comment', commentId: 'K1', seenVersion }), conflict);
  }
  assert.deepEqual(room.snapshot(), before);
  await act(room, { type: 'approve_plan', seenVersion: '0' });
  assert.equal(room.state.current, 1);
});

test('sign-off checks the actual target and a duplicate cannot erase a newer pin or change the signer', async (t) => {
  const room = fresh(t);
  await build(room);
  await build(room, 'Open Sundays 10:00 to 16:00');
  const before = room.snapshot();
  await assert.rejects(act(room, { type: 'approve_version', version: 1 }), conflict);
  assert.deepEqual(room.snapshot(), before);

  await act(room, { type: 'approve_version', version: 2, by: 'Lena' });
  await act(room, { type: 'comment', version: 1, text: 'Keep the earlier opening time' });
  const signed = room.snapshot();
  await act(room, { type: 'approve_version', version: 2, by: 'Other' });
  assert.deepEqual(room.snapshot(), signed);
  assert.equal(room.state.waitingOn, 'lead');
});

test('sign-off requires complete, passing results on the current version and no pending plan', async (t) => {
  const room = fresh(t);
  await build(room);
  const s = room.state;
  const results = s.versions[1].checks;
  const approve = () => act(room, { type: 'approve_version', version: 1 });
  for (const checks of [{}, { ...results, U: 'fail' }, { ...results, C0: 'pending' }]) {
    s.versions[1].checks = checks;
    await assert.rejects(approve(), { status: 400 });
  }
  s.versions[1].checks = results;
  s.checks[0].lastRun = 0;
  await assert.rejects(approve(), { status: 400 });
  s.checks[0].lastRun = 1;
  await act(room, { type: 'request', text: 'Open Sundays 10:00 to 16:00' });
  await assert.rejects(approve(), conflict);
  assert.deepEqual(s.approvals, []);
});

test('edits validate 24-hour times and invalidate stale editors and approvers, even within one millisecond', async (t) => {
  const room = fresh(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await act(room, { type: 'request', text: brief });
  const edit = { type: 'edit_plan', taskId: 'T1', seenPlan: room.state.plan.at };
  for (const value of ['', '08:60-17:00', '18:00–12:00', '08:30–24:00', '11:00–11:00']) {
    await assert.rejects(act(room, { ...edit, value }), { status: 400 });
  }
  await act(room, { ...edit, value: '09:00 - 15:00' });
  const edited = room.state.plan.at;
  assert.ok(edited > edit.seenPlan);
  await assert.rejects(act(room, { ...edit, value: '10:00-11:00' }), conflict);
  await assert.rejects(act(room, { type: 'approve_plan', seenPlan: edit.seenPlan }), conflict);
  assert.equal(room.state.plan.tasks[0].expectation.value, '09:00–15:00');
  await act(room, { type: 'request', text: 'Open Sundays 10:00 to 16:00' });
  await assert.rejects(act(room, { type: 'approve_plan', seenPlan: edited }), conflict);
  await act(room, { type: 'approve_plan' });
  assert.equal(room.row(1, 'Sunday'), '10:00–16:00');
});

test('a blocked dispatch can retry without changing the live ledger or resolving the wrong pin', async (t) => {
  const room = fresh(t);
  await build(room);
  const s = room.state;
  const good = structuredClone(s.checks);
  await act(room, { type: 'comment', version: 1, row: 'Monday', text: 'Open from 07:00 to 15:00' });
  await act(room, { type: 'dispatch_comment', commentId: 'K1' });
  assert.equal(s.plan.status, 'failed');
  assert.ok(s.lastFailure.checks.some((c) => c.id === 'U'));
  assert.equal(s.comments[0].status, 'dispatched');
  assert.deepEqual(s.checks, good);
  await assert.rejects(act(room, { type: 'approve_version', version: 1 }), conflict);
  const retryIds = [...s.plan.checkIds];
  const failedAt = s.plan.at;
  await act(room, { type: 'retry' });
  await assert.rejects(act(room, { type: 'retry', seenPlan: failedAt }), conflict);
  assert.deepEqual(s.plan.checkIds, retryIds);
  assert.deepEqual(s.checks, good);
  assert.equal(s.current, 1);

  await act(room, { type: 'comment', version: 1, row: 'Sunday', text: 'Close at 16:00 instead' });
  const snapshots = [];
  const off = room.onChange((state) => snapshots.push(state));
  await act(room, { type: 'dispatch_comment', commentId: 'K2' });
  off();
  assert.ok(snapshots.slice(0, -1).every((state) => state.building));
  assert.equal(s.current, 2);
  assert.equal(s.lastFailure, null);
  assert.equal(s.comments[0].status, 'open');
  assert.equal(s.comments[0].resolvedIn, undefined);
  assert.equal(s.comments[1].resolvedIn, 2);
  assert.equal(s.versions[2].forComment, 'K2');
  assert.ok(!s.checks.some((c) => retryIds.includes(c.id)));
  assert.equal(room.row(2, 'Monday'), room.row(1, 'Monday'));
  assert.equal(room.row(2, 'Sunday'), '09:00–16:00');
  await act(room, { type: 'approve_version', version: 2 });
  assert.equal(s.waitingOn, 'lead');
});

test('unsupported and mixed-scope pins reopen without a partial build or a stale plan to approve', async (t) => {
  const room = fresh(t);
  await act(room, { type: 'request', text: brief });
  for (const text of ['Make the headline bigger', 'Open Sundays 10:00 to 16:00 and make the headline bigger']) {
    await act(room, { type: 'comment', version: 0, text });
    const pin = room.state.comments.at(-1);
    await act(room, { type: 'dispatch_comment', commentId: pin.id });
    assert.equal(pin.status, 'open');
    assert.equal(room.state.plan, null);
    assert.equal(room.state.current, 0);
    await assert.rejects(act(room, { type: 'approve_plan' }), { status: 400 });
  }
  await build(room);
  assert.ok(room.state.comments.every((pin) => pin.status === 'open'));
});

test('a concurrent comment stays open without interrupting the agents or taking over a dispatch', async (t) => {
  const room = fresh(t);
  await act(room, { type: 'comment', version: 0, row: 'Sunday', text: 'Open from 09:00 to 16:00' });
  const dispatched = room.act({ type: 'dispatch_comment', commentId: 'K1', seenVersion: 0 });
  const commented = room.act({ type: 'comment', version: 0, text: 'Please keep our logo' });
  assert.equal(room.state.waitingOn, 'agents');
  await Promise.all([dispatched, commented]);
  await setImmediate();
  assert.equal(room.state.current, 1);
  assert.equal(room.state.comments[0].resolvedIn, 1);
  assert.equal(room.state.comments[1].status, 'open');
  assert.equal(room.state.waitingOn, 'lead');
});

test('restart refreshes model configuration and restores a retryable build from a legacy interrupted room', async (t) => {
  const room = fresh(t);
  await build(room);
  await act(room, { type: 'request', text: 'Open Sundays 10:00 to 16:00' });
  const s = room.state;
  const old = s.checks.find((c) => c.expect.row === 'Sunday');
  const pending = 'C' + s.nextCheck++;
  old.supersededBy = pending;
  s.checks.push({ id: pending, supersedes: old.id, status: 'pending', lastRun: null });
  s.plan.status = 'approved';
  s.plan.checkIds = [pending];
  s.model = 'previous-model';
  s.building = true;
  room.save();

  const restored = new Room('cafe', join(room.dir, '..'));
  assert.equal(restored.state.model, 'offline template');
  assert.equal(restored.state.plan.status, 'failed');
  assert.equal(restored.state.building, false);
  assert.equal(restored.state.checks.find((c) => c.id === old.id).supersededBy, undefined);
  await act(restored, { type: 'retry' });
  assert.equal(restored.state.current, 2);
  assert.equal(restored.state.checks.find((c) => c.id === old.id).supersededBy, pending);
  assert.equal(restored.row(2, 'Sunday'), '10:00–16:00');
});

function provider(t, responses) {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = { ...previous, MOCK: 'false', ALLOW_OFFLINE_FALLBACK: '', GROK_MODEL: 'test-model',
    XAI_API_KEY: 'test-only', XAI_BASE_URL: 'https://test.invalid', BUDGET_RUN_USD: '2', BUDGET_DAY_USD: '10' };
  return t.mock.method(globalThis, 'fetch', async () => {
    const reply = responses.shift();
    if (!reply) return new Response('private failure details', { status: 503 });
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] });
  });
}

const sundayTask = { section: 'hours', expectation: { kind: 'text_in_section', row: 'Sunday', value: '09:00–14:00' } };

test('a live greeting keeps the client in control and the next request clears the reply', async (t) => {
  const text = 'Hi! Which hours would you like to change?';
  provider(t, [{ tasks: [], clarification: text }, { tasks: [sundayTask] }]);
  const room = fresh(t);
  await act(room, { type: 'request', text: 'hi' });
  assert.equal(room.state.model, 'test-model');
  assert.equal(room.state.waitingOn, 'client');
  assert.deepEqual(room.snapshot().plannerReply, { kind: 'clarify', text, source: 'grok' });
  assert.equal(room.state.plan, null);
  assert.equal(room.state.current, 0);
  await act(room, { type: 'request', text: 'Open Sunday 09:00 to 14:00' });
  assert.equal(room.state.plannerReply, null);
  assert.equal(room.state.waitingOn, 'lead');
  assert.equal(room.state.plan.source, 'grok');
});

test('live outages preserve the last page, surface a safe error and never build a template', async (t) => {
  provider(t, [null, { tasks: [sundayTask] }, null]);
  const room = fresh(t);
  await act(room, { type: 'request', text: brief });
  assert.equal(room.state.plannerReply.kind, 'error');
  assert.match(room.state.plannerReply.text, /503/);
  assert.equal(room.state.plan, null);
  assert.equal(room.state.waitingOn, 'client');
  await act(room, { type: 'request', text: 'Open Sundays from 09:00 to 14:00' });
  await act(room, { type: 'approve_plan' });
  assert.equal(room.state.current, 0);
  assert.equal(room.state.plan.status, 'failed');
  assert.equal(room.state.model, 'test-model');
  assert.equal(room.state.waitingOn, 'lead');
  assert.match(room.state.lastFailure.checks[0].message, /503/);
  assert.doesNotMatch(JSON.stringify(room.snapshot()), /offline template|private failure details/);
});

test('simulated Grok planning and building with an offline repair reports the fallback on the final version', async (t) => {
  const room = fresh(t);
  await act(room, { type: 'request', text: brief });
  const replies = [
    { tasks: room.state.plan.tasks },
    { sections: { hours: getSection(room.html(0), 'hours') } }, // deliberately unchanged
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    if (!replies.length) throw new Error('simulated outage');
    return Response.json({ choices: [{ message: { content: JSON.stringify(replies.shift()) } }] });
  });
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = { ...previous, MOCK: 'false', ALLOW_OFFLINE_FALLBACK: 'true', GROK_MODEL: 'test-model', XAI_API_KEY: 'test-only',
    XAI_BASE_URL: 'https://test.invalid', BUDGET_RUN_USD: '2', BUDGET_DAY_USD: '10' };
  const restarted = new Room('cafe', join(room.dir, '..'));
  assert.equal(restarted.state.model, 'test-model');
  await build(restarted);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(restarted.state.plan.source, 'grok');
  assert.equal(restarted.state.model, 'offline template');
  assert.equal(restarted.state.versions[1].source, 'offline template');
  assert.ok(restarted.state.activity.some((e) => e.agent === 'Fixer' && e.source === 'offline template'));

  const next = structuredClone(restarted.state.plan.tasks[0]);
  next.expectation.value = '10:00–16:00';
  replies.push({ tasks: [next] }, { sections: { hours: getSection(restarted.html(1), 'hours').replace('09:00–14:00', '10:00–16:00') } });
  await build(restarted, 'Open Sundays 10:00 to 16:00');
  assert.equal(restarted.state.model, 'test-model');
  assert.equal(restarted.state.versions[2].source, 'grok');
});
