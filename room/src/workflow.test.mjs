// Exercise the real workflow, including persistence. No developer data, server or network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { heroMedia } from './media.mjs';
import { getUpload, storeUpload } from './uploads.mjs';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { heroTheme, setHeroTheme } from './theme.mjs';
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

test('discarding a blocked plan restores sign-off of the unchanged version', async (t) => {
  const room = fresh(t);
  await build(room);
  const s = room.state;
  const good = structuredClone(s.checks);
  const page = room.html(1);
  await assert.rejects(act(room, { type: 'discard_plan' }), { status: 400 }); // a built plan is history
  await act(room, { type: 'request', text: 'Open Monday from 07:00 to 15:00' });
  const proposed = s.plan.at;
  await act(room, { type: 'approve_plan' });
  assert.equal(s.plan.status, 'failed');
  await assert.rejects(act(room, { type: 'approve_version', version: 1 }), conflict);
  await assert.rejects(act(room, { type: 'discard_plan', seenPlan: proposed }), conflict);
  assert.equal(s.plan.status, 'failed');
  await act(room, { type: 'discard_plan', by: 'Raj' });
  assert.equal(s.plan, null);
  assert.equal(s.lastFailure, null);
  assert.equal(s.waitingOn, 'client');
  assert.deepEqual(s.checks, good);
  assert.equal(room.html(1), page);
  await assert.rejects(act(room, { type: 'retry' }), { status: 400 });
  const reopened = new Room('cafe', join(room.dir, '..'));
  assert.equal(reopened.state.plan, null);
  await act(reopened, { type: 'approve_version', version: 1, by: 'Lena' });
  assert.deepEqual(reopened.state.approvals.map((a) => a.version), [1]);
});

test('discarding a proposal builds nothing, and a blocked pin reopens until someone closes it', async (t) => {
  const room = fresh(t);
  const s = room.state;
  await act(room, { type: 'request', text: brief });
  await act(room, { type: 'discard_plan' });
  assert.equal(s.current, 0);
  assert.equal(s.waitingOn, 'client');
  await build(room);
  await act(room, { type: 'comment', version: 1, section: 'hours', row: 'Monday', text: 'Open from 07:00 to 15:00' });
  await act(room, { type: 'dispatch_comment', commentId: 'K1' });
  await assert.rejects(act(room, { type: 'close_comment', commentId: 'K1' }), conflict); // its plan still stands
  await act(room, { type: 'discard_plan' });
  assert.equal(s.comments[0].status, 'open');
  assert.equal(s.waitingOn, 'lead');
  await assert.rejects(act(room, { type: 'approve_version', version: 1 }), conflict);
  await act(room, { type: 'close_comment', commentId: 'K1', by: 'Raj' });
  await act(room, { type: 'approve_version', version: 1 });
  assert.equal(s.waitingOn, 'nobody');
});

test('closing an unsupported pin unblocks sign-off without claiming the change was made', async (t) => {
  const room = fresh(t);
  await build(room);
  const s = room.state;
  const text = 'Espresso should be 3.50';
  await act(room, { type: 'comment', version: 1, section: 'menu', text });
  await act(room, { type: 'dispatch_comment', commentId: 'K1' });
  const [pin] = s.comments;
  assert.ok(pin.needsHuman);
  await assert.rejects(act(room, { type: 'approve_version', version: 1 }), conflict);
  await assert.rejects(act(room, { type: 'close_comment', commentId: 'K1', seenText: 'Older wording' }), conflict);
  await assert.rejects(act(room, { type: 'close_comment', commentId: 'K9' }), conflict);
  assert.equal(pin.status, 'open');
  await act(room, { type: 'close_comment', commentId: 'K1', seenText: text, by: 'Raj' });
  assert.equal(pin.status, 'closed');
  assert.equal(pin.closedBy, 'Raj');
  assert.equal(pin.resolvedIn, undefined);
  assert.equal(pin.text, text);
  assert.equal(s.current, 1);
  assert.equal(s.waitingOn, 'client');
  for (const type of ['close_comment', 'edit_comment']) await assert.rejects(act(room, { type, commentId: 'K1', text: 'x' }), conflict);
  await assert.rejects(act(room, { type: 'dispatch_comment', commentId: 'K1' }), { status: 400 });
  // Another open pin still holds the sign-off.
  await act(room, { type: 'comment', version: 1, section: 'hero', text: 'Make it green' });
  await assert.rejects(act(room, { type: 'approve_version', version: 1 }), conflict);
  await act(room, { type: 'close_comment', commentId: 'K2', by: 'Lena' });
  assert.equal(s.activity.at(-1).agent, 'Client');
  await act(room, { type: 'approve_version', version: 1 });
  assert.equal(s.waitingOn, 'nobody');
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

test('one dispatch resolves a green hero pin on an approved page and keeps the original sign-off', async (t) => {
  const room = fresh(t);
  await build(room);
  await act(room, { type: 'approve_version', version: 1 });
  const original = room.html(1);
  const text = 'make it look different and green';
  await act(room, { type: 'comment', version: 1, section: 'hero', text });
  await act(room, { type: 'dispatch_comment', commentId: 'K1', seenText: text });
  const s = room.state;
  assert.equal(s.current, 2);
  assert.equal(s.plan.status, 'built');
  assert.equal(s.comments[0].status, 'resolved');
  assert.equal(s.comments[0].resolvedIn, 2);
  assert.equal(s.waitingOn, 'client');
  assert.deepEqual(s.approvals.map((a) => a.version), [1]);
  assert.equal(room.html(1), original);
  assert.equal(heroTheme(room.html(2)), 'green');
  for (const id of ['hero', 'hours', 'booking']) assert.equal(getSection(room.html(2), id), getSection(original, id));
  assert.deepEqual(Object.values(s.versions[2].checks), Array(5).fill('pass'));
  await assert.rejects(act(room, { type: 'dispatch_comment', commentId: 'K1' }), { status: 400 });
  const green = s.checks.find((c) => c.kind === 'section_theme');
  await act(room, { type: 'comment', version: 2, section: 'hero', text: 'Make it blue' });
  await act(room, { type: 'dispatch_comment', commentId: 'K2' });
  assert.equal(s.current, 3);
  assert.equal(heroTheme(room.html(3)), 'blue');
  const active = s.checks.filter((c) => !c.supersededBy && c.kind === 'section_theme');
  assert.equal(active.length, 1);
  assert.equal(active[0].supersedes, green.id);
  assert.deepEqual(active[0].change, { from: 'green', to: 'blue' });
  await build(room, 'Open Sundays from 09:00 to 16:00');
  assert.equal(heroTheme(room.html(4)), 'blue');
});

test('unsupported pins keep their reason after reload and require a revision before a new dispatch', async (t) => {
  const first = fresh(t);
  const text = 'Make the headline bigger';
  const send = { type: 'dispatch_comment', commentId: 'K1' };
  const edit = { type: 'edit_comment', commentId: 'K1' };
  await act(first, { type: 'comment', version: 0, section: 'hero', text });
  await act(first, send);
  const room = new Room('cafe', join(first.dir, '..'));
  const pin = room.state.comments[0];
  assert.ok(pin.needsHuman);
  assert.equal(pin.status, 'open');
  const before = room.snapshot();
  await assert.rejects(act(room, send), conflict);
  await assert.rejects(act(room, { ...edit, text }), { status: 400 });
  assert.deepEqual(room.snapshot(), before);
  await act(room, { ...edit, text: 'Make it green' });
  assert.equal(pin.needsHuman, undefined);
  assert.equal(pin.section, 'hero');
  await assert.rejects(act(room, { ...send, seenText: text }), conflict);
  await act(room, { ...send, seenText: pin.text });
  assert.equal(room.state.comments.length, 1);
  assert.equal(pin.resolvedIn, 1);
  assert.equal(heroTheme(room.html(1)), 'green');
  await assert.rejects(act(room, { ...edit, text: 'Another change' }), conflict);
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

test('a transient outage permits retry, while a question stays with its pin until a revision', async (t) => {
  const clarification = 'Which color would you like on the banner?';
  const calls = provider(t, [null, { tasks: [], clarification }, {
    tasks: [{ section: 'hero', expectation: { kind: 'section_theme', theme: 'green' } }],
  }]);
  const room = fresh(t);
  const send = { type: 'dispatch_comment', commentId: 'K1' };
  await act(room, { type: 'comment', version: 0, section: 'hero', text: 'Change this' });
  await act(room, send);
  const pin = room.state.comments[0];
  assert.equal(pin.needsHuman, undefined);
  assert.equal(room.state.plannerReply.kind, 'error');
  await act(room, send);
  assert.equal(pin.needsHuman, clarification);
  assert.equal(room.state.plannerReply.forComment, pin.id);
  await assert.rejects(act(room, send), conflict);
  await assert.rejects(act(room, { type: 'edit_comment', commentId: pin.id, text: ' Change   THIS ' }), { status: 400 });
  assert.equal(calls.mock.callCount(), 2);
  await act(room, { type: 'edit_comment', commentId: pin.id, by: room.state.leadName, text: 'Make it green' });
  assert.equal(room.state.plannerReply, null);
  await act(room, send);
  assert.equal(calls.mock.callCount(), 3);
  assert.equal(pin.resolvedIn, 1);
  assert.equal(room.state.versions[1].source, 'theme renderer');
});

test('pin memory survives a restart and restores only the background across a button rename', async (t) => {
  const room = fresh(t);
  await build(room);
  await build(room, 'Make the banner green');
  const label = { section: 'hero', expectation: { kind: 'link_target_exists', href: '#booking', label: 'Reserve a cafe' } };
  const calls = provider(t, [
    { tasks: [label] },
    { sections: { hero: getSection(room.html(2), 'hero').replace('Reserve a table', 'Reserve a cafe') } },
    { clarification: 'Which change should I reverse?' }, { restore: true, tasks: [] }, { restore: true }, { restore: true },
  ]);
  await build(room, 'Change the booking button to Reserve a cafe');
  await act(room, { type: 'approve_version', version: 3 });
  const third = room.html(3);
  const send = { type: 'dispatch_comment', commentId: 'K1' };
  await act(room, { type: 'comment', version: 3, section: 'hero', text: 'reverse the previous one' });
  await act(room, send);
  assert.match(room.state.comments[0].needsHuman, /Which change/);
  const reopened = new Room('cafe', join(room.dir, '..'));
  await assert.rejects(act(reopened, send), conflict);
  await act(reopened, { type: 'edit_comment', commentId: 'K1', text: 'the bg' });
  await act(reopened, send);
  assert.equal(reopened.state.current, 4);
  assert.equal(reopened.state.comments[0].resolvedIn, 4);
  const prompt = JSON.parse(calls.mock.calls[3].arguments[1].body).messages[1].content;
  assert.match(prompt, /earlier clarification turns/);
  assert.match(prompt, /reverse the previous one/);
  assert.match(prompt, /verified restore candidate/);
  assert.match(prompt, /"before":"classic","after":"green"/);
  assert.equal(reopened.html(4), setHeroTheme(third, 'classic'));
  assert.deepEqual(reopened.state.versions[4].restores, [{ version: 1, field: 'Hero theme', mode: 'undo' }]);
  assert.deepEqual(reopened.state.approvals.map((a) => a.version), [3]);
  const next = new Room('cafe', join(room.dir, '..'));
  await build(next, 'Redo the background');
  assert.equal(next.html(5), third);
  assert.equal(next.state.versions[5].restores[0].version, 3);
  assert.doesNotMatch(JSON.parse(calls.mock.calls[4].arguments[1].body).messages[1].content, /reverse the previous one/);
  await build(next, 'Undo the booking button text');
  assert.equal(next.html(6), next.html(2));
  assert.equal(next.html(3), third);
  assert.equal(calls.mock.callCount(), 6);
});

test('a client clarification belongs only to its own request and a named version restores exactly one field', async (t) => {
  const room = fresh(t);
  await build(room);
  await build(room, 'Make the hero green');
  await build(room, 'Make the hero blue');
  await act(room, { type: 'request', text: 'reverse the previous one' });
  assert.equal(room.state.plannerReply.kind, 'clarify');
  assert.equal(room.state.plan, null);
  await build(room, 'the background');
  assert.equal(heroTheme(room.html(4)), 'green');
  await build(room, 'Restore the background from v1 and keep the button');
  assert.equal(room.html(5), room.html(1));
  assert.equal(room.state.versions[5].restores[0].mode, 'restore');
  assert.equal(room.state.brief.turns, undefined);
  await act(room, { type: 'request', text: 'Undo Sunday hours' });
  await assert.rejects(act(room, { type: 'edit_plan', taskId: 'T1', value: '01:00–15:00' }), { status: 400 });
  await act(room, { type: 'approve_plan' });
  assert.equal(room.row(6, 'Sunday'), 'Closed');
  await build(room, 'redo Sunday hours');
  assert.equal(room.row(7, 'Sunday'), '09:00–14:00');
  assert.equal(getSection(room.html(7), 'hero'), getSection(room.html(3), 'hero'));
  await act(room, { type: 'reset' });
  assert.deepEqual(room.memory().history, []);
  assert.equal(room.state.brief, null);
});

test('ambiguous, nonexistent and mismatched restores cannot apply a guessed value', async (t) => {
  const room = fresh(t);
  await build(room);
  await build(room, 'Make the hero green');
  for (const text of ['Restore the background from v80', 'Redo the background', 'Undo Monday hours', 'Undo the button and background', 'Undo the booking button']) {
    await act(room, { type: 'request', text });
    assert.equal(room.state.plan, null, text);
    assert.ok(room.state.plannerReply?.text);
  }
  provider(t, [{ tasks: [{ section: 'hero', expectation: { kind: 'section_theme', theme: 'rose' } }] }]);
  await act(room, { type: 'request', text: 'restore the previous background' });
  assert.equal(room.state.plan, null);
  assert.equal(room.state.current, 2);
  assert.equal(heroTheme(room.html(2)), 'green');
});

const tinyPhoto = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('a delayed close cannot discard a photo added without changing the pin text', async (t) => {
  const room = fresh(t);
  const text = 'I want this to be a photo of my cafe from outside';
  await act(room, { type: 'comment', version: 0, section: 'hero', text });
  await act(room, { type: 'dispatch_comment', commentId: 'K1' });
  const close = { type: 'close_comment', commentId: 'K1', seenText: text, seenAttachmentId: null };
  const photo = storeUpload(room.dir, 'outside.png', 'image/png', tinyPhoto);
  await act(room, { type: 'edit_comment', commentId: 'K1', text, attachmentId: photo.id });
  await assert.rejects(act(room, close), conflict);
  const pin = room.state.comments[0];
  assert.equal(pin.status, 'open');
  assert.equal(pin.attachment.id, photo.id);
  await act(room, { ...close, seenAttachmentId: photo.id });
  assert.equal(pin.status, 'closed');
  assert.equal(pin.attachment.id, photo.id);
});

test('a photo completes an unchanged pin only after review, with no file details in model prompts', async (t) => {
  const calls = provider(t, [
    { tasks: [sundayTask] }, // A stray suggestion cannot resolve a pin with a missing photo.
    { useAttachment: true, mediaId: 'b'.repeat(32) },
    { restore: true, tasks: [] },
  ]);
  const room = fresh(t);
  const text = 'I want this to be a photo of my cafe from outside';
  const send = { type: 'dispatch_comment', commentId: 'K1', seenText: text };
  await act(room, { type: 'comment', version: 0, section: 'hero', text });
  await act(room, send);
  const pin = room.state.comments[0];
  assert.match(pin.needsHuman, /Upload.*Generate illustration/);
  assert.equal(room.state.current, 0);
  const photo = storeUpload(room.dir, 'private-outside.png', 'image/png', tinyPhoto);
  const save = { type: 'edit_comment', commentId: pin.id, text, attachmentId: photo.id };
  await assert.rejects(act(room, { ...save, attachmentId: '../missing' }), { status: 400 });
  await act(room, save);
  assert.equal(pin.text, text);
  assert.equal(pin.needsHuman, undefined);
  await assert.rejects(act(room, { ...send, seenAttachmentId: null }), conflict);
  await act(room, { ...send, seenAttachmentId: photo.id });
  assert.equal(pin.status, 'resolved');
  assert.equal(heroMedia(room.html(1)).mediaId, photo.id);
  await build(room, 'Undo the photo');
  assert.equal(room.html(2), room.html(0));
  const prompts = calls.mock.calls.map((call) => call.arguments[1].body).join(' ');
  assert.match(prompts, /Local attachment: image/);
  for (const privateValue of [photo.id, photo.name, tinyPhoto.toString('base64'), '/room/cafe/uploads/']) {
    assert.equal(prompts.includes(privateValue), false);
  }
});

test('photo, video and original banner survive restarts, content edits and scoped undo and redo', async (t) => {
  const room = fresh(t);
  const photo = storeUpload(room.dir, 'shop.png', 'image/png', tinyPhoto);
  const video = storeUpload(room.dir, 'tour.mp4', 'video/mp4',
    Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'));
  await build(room, 'Make the banner green');
  for (const item of [photo, video]) {
    await act(room, { type: 'request', attachmentId: item.id });
    await act(room, { type: 'approve_plan' });
    assert.equal(heroMedia(room.html(room.state.current)).mediaId, item.id);
  }
  await build(room, 'Open Sundays 10:00 to 16:00');
  const again = new Room('cafe', dirname(room.dir));
  await build(again, 'Bring back the previous background');
  assert.equal(heroMedia(again.html(5)).mediaId, photo.id);
  assert.equal(again.row(5, 'Sunday'), '10:00–16:00');
  assert.equal(heroTheme(again.html(5)), 'green');
  await build(again, 'Redo the background');
  assert.equal(again.html(6), room.html(4));
  await build(again, 'Restore the original picture');
  assert.equal(heroMedia(again.html(7)).mediaKind, 'original');
  assert.equal(heroTheme(again.html(7)), 'green');
  assert.equal(again.state.checks.filter((c) => c.kind === 'hero_media' && !c.supersededBy).length, 1);
});

test('illustration generation requires live mode and remains a draft until the client submits it', async (t) => {
  const room = fresh(t);
  const request = { text: 'Draw a small cafe with a red awning' };
  await assert.rejects(room.generate(request), { status: 503 });
  provider(t, [{ background: '#ffbbcc', shapes: Array(6).fill(['rect', '#001122', 1, 2, 20, 40]) }]);
  const before = room.snapshot();
  const draft = await room.generate(request);
  assert.equal(draft.generated, true);
  assert.equal(draft.mime, 'image/svg+xml');
  assert.deepEqual(getUpload(room.dir, draft.id), draft);
  assert.deepEqual(room.snapshot(), before);
  await assert.rejects(room.generate(request), { status: 502 });
  assert.equal(room.generating, false);
  assert.deepEqual(room.snapshot(), before);
});

test('a generated pin cannot be signed off on its base version, even after a revision and restart', async (t) => {
  const room = fresh(t);
  await build(room);
  const old = room.html(1);
  provider(t, [
    { tasks: [], clarification: 'Upload your file or choose Generate illustration.' },
    { background: '#ffbbcc', shapes: Array(6).fill(['rect', '#001122', 1, 2, 20, 40]) },
    { useAttachment: true, tasks: [] },
  ]);
  const text = 'Use a photo of my cafe from outside';
  const send = { type: 'dispatch_comment', commentId: 'K1', seenText: text };
  const approve = { type: 'approve_version', version: 1, seenVersion: 1 };
  await act(room, { type: 'comment', text, version: 1, section: 'hero' });
  await act(room, send);
  await assert.rejects(act(room, approve), { status: 409, message: /K1.*v1/ });
  const image = await room.generate({ text });
  await act(room, { type: 'edit_comment', commentId: 'K1', text, attachmentId: image.id });
  const saved = room.snapshot();
  const again = new Room('cafe', dirname(room.dir));
  await assert.rejects(act(again, approve), (error) => {
    assert.equal(error.status, 409);
    assert.deepEqual(error.room, saved);
    return true;
  });
  assert.deepEqual(again.snapshot(), saved);
  assert.equal(again.html(1), old);
  await act(again, { ...send, seenAttachmentId: image.id });
  assert.equal(again.state.current, 2);
  assert.equal(again.state.versions[2].forComment, 'K1');
  assert.equal(again.state.comments[0].resolvedIn, 2);
  assert.equal(heroMedia(again.html(2)).mediaId, image.id);
  assert.deepEqual(again.state.approvals, []);
  await act(again, { type: 'approve_version', version: 2 });
  assert.deepEqual(again.state.approvals.map((a) => a.version), [2]);
  assert.match(again.state.activity.at(-1).text, /Approved v2 for K1/);
  assert.equal(again.state.waitingOn, 'nobody');
});

test('a later pin on a signed page never reopens its approval or inherits it', async (t) => {
  const room = fresh(t);
  await build(room);
  const approve = { type: 'approve_version', version: 1 };
  await act(room, approve);
  await act(room, { type: 'comment', version: 1, section: 'hero', text: 'Make this green' });
  const before = room.snapshot();
  await act(room, approve);
  assert.deepEqual(room.snapshot(), before);
  await act(room, { type: 'dispatch_comment', commentId: 'K1' });
  assert.equal(room.state.current, 2);
  assert.deepEqual(room.state.approvals.map((a) => a.version), [1]);
  assert.equal(room.state.waitingOn, 'client');
});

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
