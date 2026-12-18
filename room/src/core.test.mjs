import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HttpError, RoomCore } from './core.mjs';

process.env.MOCK = 'true';
const seed = readFileSync(new URL('../seed/site.html', import.meta.url), 'utf8');

// Exercise the host contract independently of the server, filesystem and API.
class MemoryRoom extends RoomCore {
  constructor(storage) {
    super({ clientName: 'Owner', leadName: 'Editor' });
    this.storage = storage;
    this.state = structuredClone(storage.state);
    if (this.state) this.restore();
    else this.reset();
  }

  resetStorage() { this.storage.pages = []; return seed; }
  writeVersion(n, html) { this.storage.pages[n] = html; }
  html(n) { return this.storage.pages[n]; }
  persist() { this.storage.state = structuredClone(this.state); }
  attachment(id) { if (id != null) throw new HttpError(400, 'Unknown file'); }
}

async function act(room, action) {
  await room.act({ seenVersion: room.state.current, ...action });
  if (!room.state.building) return;
  await new Promise((resolve) => {
    const unsubscribe = room.onChange((state) => {
      if (!state.building) { unsubscribe(); resolve(); }
    });
  });
}

test('a storage-only host can recover a pin, enforce sign-off, restore its history and reset', async () => {
  const storage = {};
  const client = new MemoryRoom(storage);
  assert.equal(client.html(0), seed);
  await act(client, { type: 'request', text: 'Open Sundays from 09:00 to 14:00' });
  await act(client, { type: 'approve_plan' });
  await act(client, { type: 'comment', version: 1, section: 'hours', row: 'Sunday', text: 'Close at 16:00 instead' });

  const lead = new MemoryRoom(storage);
  await assert.rejects(act(lead, { type: 'approve_version', version: 1 }), { status: 409 });
  await act(lead, { type: 'dispatch_comment', commentId: 'K1' });
  assert.equal(lead.row(1, 'Sunday'), '09:00–14:00');
  assert.equal(lead.row(2, 'Sunday'), '09:00–16:00');
  await act(lead, { type: 'approve_version', version: 2 });

  const reopened = new MemoryRoom(storage);
  assert.equal(reopened.state.approvals[0].by, 'Owner');
  assert.equal(reopened.state.versions[2].forComment, 'K1');
  assert.equal(reopened.memory().history.at(-1).after, '09:00–16:00');
  await act(reopened, { type: 'reset' });
  assert.deepEqual(storage.pages, [seed]);
  assert.deepEqual(storage.state.approvals, []);
  assert.equal(storage.state.leadName, 'Editor');
});
