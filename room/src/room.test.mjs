// Stale-approval guard. Assigned in GitHub issue #3.
process.env.MOCK = 'true';

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HttpError, Room } from './room.mjs';

function freshRoom() {
  return new Room('test', mkdtempSync(join(tmpdir(), 'room-')));
}

async function until(pred, label) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > 8000) throw new Error(`timeout: ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Request → proposed plan → approve → wait until the build finishes. */
async function buildVersion(room, text) {
  const seenVersion = room.state.current;
  await room.act({ type: 'request', text, by: 'Lena', seenVersion });
  await until(() => room.state.plan?.status === 'proposed', 'plan proposed');
  await room.act({ type: 'approve_plan', seenVersion: room.state.current, by: 'Raj' });
  await until(() => !room.state.building && room.state.current === seenVersion + 1, 'build finished');
}

test('approve_version of the current version stores the approval', async () => {
  const room = freshRoom();
  await buildVersion(room, 'Open Sundays 09:00 to 14:00');
  const n = room.state.current;
  await room.act({ type: 'approve_version', version: n, seenVersion: n, by: 'Lena' });
  assert.equal(room.state.approvals.length, 1);
  assert.equal(room.state.approvals[0].version, n);
  assert.equal(room.state.approvals[0].by, 'Lena');
});

test('approve_version of an older version is rejected and changes nothing', async () => {
  const room = freshRoom();
  await buildVersion(room, 'Open Sundays 09:00 to 14:00');
  await room.act({ type: 'comment', version: 1, section: 'hours', text: 'Close at 16:00 instead', by: 'Lena', seenVersion: 1 });
  const comment = room.state.comments[0];
  await room.act({ type: 'dispatch_comment', commentId: comment.id, seenVersion: room.state.current, by: 'Raj' });
  await until(() => !room.state.building && room.state.current === 2, 'v2 built');

  const before = JSON.stringify(room.state.approvals);
  const currentBefore = room.state.current;
  await assert.rejects(
    () => room.act({ type: 'approve_version', version: 1, seenVersion: 1, by: 'Lena' }),
    (err) => err instanceof HttpError && err.status === 409 && /newer version \(v2\)/.test(err.message),
  );
  assert.equal(JSON.stringify(room.state.approvals), before);
  assert.equal(room.state.current, currentBefore);
});

test('comment on an older version stays allowed after a newer version exists', async () => {
  const room = freshRoom();
  await buildVersion(room, 'Open Sundays 09:00 to 14:00');
  await room.act({ type: 'comment', version: 1, section: 'hours', text: 'Close at 16:00 instead', by: 'Lena', seenVersion: 1 });
  await room.act({ type: 'dispatch_comment', commentId: room.state.comments[0].id, seenVersion: 1, by: 'Raj' });
  await until(() => !room.state.building && room.state.current === 2, 'v2 built');

  await room.act({ type: 'comment', version: 1, section: 'hours', text: 'The Monday hours should stay', by: 'Lena', seenVersion: 1 });
  const pinned = room.state.comments.at(-1);
  assert.equal(pinned.version, 1);
  assert.equal(pinned.status, 'open');
});

test('approve_plan while a build is running returns 409', async () => {
  const room = freshRoom();
  await room.act({ type: 'request', text: 'Open Sundays 09:00 to 14:00', by: 'Lena', seenVersion: 0 });
  await until(() => room.state.plan?.status === 'proposed', 'plan proposed');
  room.state.building = true;
  await assert.rejects(
    () => room.act({ type: 'approve_plan', seenVersion: room.state.current, by: 'Raj' }),
    (err) => err instanceof HttpError && err.status === 409,
  );
  assert.equal(room.state.plan.status, 'proposed');
  assert.equal(room.state.building, true);
});
