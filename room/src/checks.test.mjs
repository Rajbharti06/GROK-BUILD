import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HERO_THEMES, heroTheme, setHeroTheme } from './theme.mjs';
import { runCheck, runLedger, baseChecks } from './checks.mjs';
import { setSection, getSection, extractTimes } from './html.mjs';

const seed = readFileSync(new URL('../seed/site.html', import.meta.url), 'utf8');
const sunday = (v) => setSection(seed, 'hours', getSection(seed, 'hours').replace('<th>Sunday</th><td>Closed</td>', `<th>Sunday</th><td>${v}</td>`));
const C1 = { id: 'C1', kind: 'text_in_section', section: 'hours', expect: { row: 'Sunday', value: '09:00–14:00', forbid: 'Closed' } };
const C2 = { id: 'C2', kind: 'link_target_exists', section: 'hero', expect: { href: '#booking', label: 'Reserve a table' } };

test('Sunday hours check fails on seed and passes after edit', () => {
  assert.equal(runCheck(C1, seed).status, 'fail');
  assert.equal(runCheck(C1, sunday('9:00 - 14:00')).status, 'pass');
  assert.equal(runCheck(C1, sunday('09:00–16:00')).status, 'fail');
});

test('booking link check', () => {
  assert.equal(runCheck(C2, seed).status, 'fail');
  const withLink = setSection(seed, 'hero', getSection(seed, 'hero') + '<a href="#booking">Reserve a table</a>');
  assert.equal(runCheck(C2, withLink).status, 'pass');
  const wrong = setSection(seed, 'hero', getSection(seed, 'hero') + '<a href="#nowhere">Reserve a table</a>');
  assert.equal(runCheck(C2, wrong).status, 'fail');
});

test('safe markup blocks scripts, handlers and outside links', () => {
  const [C0] = baseChecks();
  assert.equal(runCheck(C0, seed).status, 'pass');
  for (const bad of ['<script>x()</script>', '<a href="#booking" onclick="x()">a</a>', '<a href="https://evil.example">a</a>', '<img src=x>']) {
    assert.equal(runCheck(C0, setSection(seed, 'hero', bad)).status, 'fail', bad);
  }
});

test('unchanged check catches a moved Monday or menu', () => {
  const [, U] = baseChecks();
  assert.equal(runCheck(U, sunday('09:00–14:00'), seed).status, 'pass');
  const monday = seed.replace('<th>Monday</th><td>07:30–18:00</td>', '<th>Monday</th><td>09:00–17:00</td>');
  assert.equal(runCheck(U, monday, seed).status, 'fail');
  assert.equal(runCheck(U, seed.replace('€3.20', '€2.80'), seed).status, 'fail');
});

test('a theme approval permits only the exact palette on the hero and can restore the original', () => {
  const green = setHeroTheme(seed, 'green');
  const C3 = { id: 'C3', kind: 'section_theme', section: 'hero', expect: { theme: 'green' } };
  const ledger = [...baseChecks(), C3];
  assert.equal(runLedger(ledger, green, seed).passed, true);
  assert.equal(runLedger(ledger, seed, seed).passed, false);
  assert.equal(runLedger(baseChecks(), green, seed).passed, false);
  assert.equal(runLedger(ledger, setHeroTheme(seed, 'blue'), seed).passed, false);
  for (const candidate of [
    green.replace('#064e3b', '#000000'),
    green.replace('</head>', '<style>body{display:none}</style></head>'),
    green.replace('<title>', '<script>alert(1)</script><title>'),
    setSection(green, 'hero', '<style>body{display:none}</style><p>Hello</p>'),
  ]) {
    assert.equal(runLedger(ledger, candidate, seed).checks[0].status, 'fail');
  }
  for (const name of HERO_THEMES) {
    const next = setHeroTheme(green, name);
    assert.equal(heroTheme(next), name);
    assert.equal(setHeroTheme(next, 'classic'), seed);
  }
  for (const bad of ['purple', 'constructor', 'green}</style>', null]) {
    assert.throws(() => setHeroTheme(seed, bad));
  }
});

test('superseded checks are skipped', () => {
  const ledger = [...baseChecks(), { ...C1, supersededBy: 'C3' }, { ...C1, id: 'C3', expect: { row: 'Sunday', value: '09:00–16:00', forbid: 'Closed' } }];
  assert.equal(runLedger(ledger, sunday('09:00–16:00'), seed).passed, true);
});

test('time extraction', () => {
  assert.deepEqual(extractTimes('Open Sundays from 09:00 to 14:00'), ['09:00', '14:00']);
  assert.deepEqual(extractTimes('close at 4pm'), ['16:00']);
  assert.deepEqual(extractTimes('2,000 boxes'), []);
});

test('markup must stay within the editable sections and use only allowed attributes', () => {
  const [C0] = baseChecks();
  const hero = getSection(seed, 'hero');
  for (const bad of [
    '</section><script>bad()</script><section>',
    '<p style="display:none">hidden</p>', '<div/onload="bad()">Click</div>',
    '<a href="#booking" href="#hours">Bad</a>', '<button formaction="other">Bad</button>',
    '<p><strong>Broken</p>', '<a href="#unknown">Bad</a>',
  ]) {
    assert.equal(runCheck(C0, setSection(seed, 'hero', hero + bad), seed).status, 'fail', bad);
  }
  assert.equal(runCheck(C0, setSection(seed, 'hero', hero + '<br/><a href="#booking">Reserve a table</a>'), seed).status, 'pass');
});

test('reject conflicting hours and misleading booking labels', () => {
  assert.equal(runCheck(C1, sunday('09:00–14:00 or 10:00–18:00')).status, 'fail');
  const twice = sunday('09:00–14:00').replace('</table>', '<tr><th>Sunday</th><td>Closed</td></tr></table>');
  assert.equal(runCheck(C1, twice).status, 'fail');
  const bad = setSection(seed, 'hero', '<a href="#booking">Do not Reserve a table</a>');
  assert.equal(runCheck(C2, bad).status, 'fail');
});
