import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { baseChecks, runLedger } from './checks.mjs';
import { drawIllustration } from './illustration.mjs';
import { heroMedia, mediaExpectation, mediaFromValue, setHeroMedia, stripMedia } from './media.mjs';
import { setHeroTheme } from './theme.mjs';

const seed = readFileSync(new URL('../seed/site.html', import.meta.url), 'utf8');
const item = { kind: 'video', id: 'a'.repeat(32) };
const ledger = [...baseChecks(), { id: 'C1', section: 'hero', kind: 'hero_media', expect: mediaExpectation(item) }];

test('the safety check authorizes only the selected media with the exact trusted markup', () => {
  const parent = setHeroTheme(seed, 'green');
  const video = setHeroMedia(parent, mediaExpectation(item));
  assert.ok(runLedger(ledger, video, parent).passed);
  assert.equal(stripMedia(video), parent);
  assert.equal(heroMedia(video).mediaId, item.id);
  assert.equal(runLedger(baseChecks(), video, parent).passed, false);
  for (const candidate of [
    video.replace(' muted', ' onerror="alert(1)" muted'),
    video.replace('/room/cafe/', 'https://other.invalid/'),
    video.replace('isolation: isolate', 'display: none'),
    video.replace('</video>', '</video><video></video>'),
    video.replaceAll(item.id, 'b'.repeat(32)),
    setHeroMedia(video, mediaExpectation({ ...item, kind: 'image' })),
    parent,
  ]) {
    assert.equal(runLedger(ledger, candidate, parent).passed, false);
  }
  assert.throws(() => setHeroMedia(seed, mediaExpectation({ ...item, id: '../secret' })));
  assert.equal(mediaFromValue('image:' + item.id + ':extra'), null);
});

test('illustration geometry rejects unsafe markup, unbounded shapes and URL paints', () => {
  const rect = ['rect', '#445566', 10, 20, 200, 300];
  const draw = (last) => drawIllustration({ background: '#ffbbcc', shapes: [...Array(5).fill(rect), last] });
  assert.match(draw(['ellipse', '#221122', 1, 2, 3, 4]), /<ellipse fill="#221122"/);
  for (const bad of [
    ['path', '#000000', 'M0 0 Z"/><script>alert(1)</script>'],
    ['rect', 'url(https://other.invalid)', 1, 1, 2, 2],
    ['rect', '#ffccdd', 0, 0, 1, 60000],
    ['image', '#ffffee', 1, 2, 3, 4],
  ]) assert.throws(() => draw(bad), /invalid illustration/);
});
