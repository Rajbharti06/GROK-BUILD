import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Room } from './room.mjs';
import { redactDeep } from './redact.mjs';

test('redaction preserves valid JSON with quotes, line breaks and sensitive fields', () => {
  const credential = 'contains"a\nline';
  const original = { notes: [credential, 'plain text', true, null], nested: { password: 'ignored' } };
  assert.deepEqual(redactDeep(original, [credential]), {
    notes: ['[redacted]', 'plain text', true, null], nested: { password: '[redacted]' },
  });
  assert.equal(original.notes[0], credential);
});

test('accidental tokens in a comment never enter room storage, timeline or snapshots', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-redact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const room = new Room('test', dir);
  const placeholder = 'grok_' + 'n'.repeat(60);
  let snapshot;
  room.onChange((value) => { snapshot = value; });
  await room.act({ type: 'comment', version: 0, text: 'My note ' + placeholder, by: placeholder });
  assert.equal(snapshot.comments[0].text, 'My note [redacted]');
  for (const name of ['room.json', 'timeline.jsonl']) {
    assert.ok(!readFileSync(join(dir, 'test', name), 'utf8').includes(placeholder.slice(0, 20)));
  }
});
