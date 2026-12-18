import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { review } from './agents/argus.mjs';
import { build, templateBuild } from './agents/builder.mjs';
import { fix } from './agents/fixer.mjs';
import { defaultPlan, plan } from './agents/planner.mjs';
import { Budget } from './budget.mjs';
import { baseChecks } from './checks.mjs';
import { getSection } from './html.mjs';
import { HERO_THEMES, heroTheme, setHeroTheme } from './theme.mjs';
import { AgentError, agentSource, isMock, modelName } from './llm.mjs';

// node --test isolates this file in its own process. No real credentials, network or room data.
Object.assign(process.env, {
  MOCK: 'true', DISPATCH_BUILD_KEY: '', DISPATCH_BUILD_MODEL: '', ALLOW_OFFLINE_FALLBACK: '',
  XAI_API_KEY: 'test-only-placeholder', XAI_BASE_URL: 'https://stub.invalid/v1/',
  GROK_MODEL: 'grok-4.7', GROK_TIMEOUT_MS: '1000',
});
const seed = readFileSync(new URL('../seed/site.html', import.meta.url), 'utf8');
const message = 'Open Sundays from 09:00 to 14:00 and add a Reserve a table button that takes visitors to our booking section.';
const request = { html: seed, message, ledger: baseChecks() };
const hours = { section: 'hours', expectation: { kind: 'text_in_section', row: 'Sunday', value: '9:00 - 14:00' } };
const booking = { section: 'hero', expectation: { kind: 'link_target_exists', label: 'Reserve a table', href: '#booking' } };
const green = { section: 'hero', expectation: { kind: 'section_theme', theme: 'green' } };
const heroPin = { ...request, message: 'make it look different and green', section: 'hero' };
const hero = getSection(seed, 'hero') + '<a href="#booking">Reserve a table</a>';
const sunday = (value) => getSection(seed, 'hours').replace('Closed', value);

test('only the explicit Build key selects the SDK, and mock mode always wins', (t) => {
  const { MOCK, DISPATCH_BUILD_KEY, DISPATCH_BUILD_MODEL, XAI_API_KEY } = process.env;
  t.after(() => Object.assign(process.env, { MOCK, DISPATCH_BUILD_KEY, DISPATCH_BUILD_MODEL, XAI_API_KEY }));
  process.env.MOCK = 'false';
  assert.equal(agentSource(), 'grok');
  process.env.DISPATCH_BUILD_KEY = 'test-only-placeholder';
  assert.equal(agentSource(), 'grok build');
  assert.equal(modelName(), 'Grok Build · auto');
  process.env.DISPATCH_BUILD_MODEL = 'selected-model';
  process.env.XAI_API_KEY = '';
  assert.equal(isMock(), false);
  assert.equal(modelName(), 'Grok Build · selected-model');
  process.env.MOCK = 'true';
  assert.equal(agentSource(), 'offline template');
  process.env.MOCK = 'false';
  process.env.DISPATCH_BUILD_KEY = ' ';
  assert.equal(isMock(), true);
});

function checksFor(tasks) {
  return tasks.map(({ section, expectation: { kind, ...expect } }, i) => ({ id: 'C' + (i + 1), kind, section, expect }));
}

function fakeGrok(t, ...replies) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push({ url, ...JSON.parse(opts.body), auth: opts.headers.authorization });
    const reply = replies.shift();
    if (typeof reply === 'function') return reply(opts);
    if (reply instanceof Response) return reply;
    const content = typeof reply === 'string' ? reply : JSON.stringify(reply);
    return Response.json({ choices: [{ message: { content } }], usage: { cost_usd: 0.01 } });
  });
  process.env.MOCK = 'false';
  t.after(() => { process.env.MOCK = 'true'; });
  return calls;
}

function optIntoFallback(t) {
  process.env.ALLOW_OFFLINE_FALLBACK = 'true';
  t.after(() => { process.env.ALLOW_OFFLINE_FALLBACK = ''; });
}

function testBudget(t, run, day) {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-budget-'));
  const budget = new Budget(dir, run, day);
  t.after(() => { rmSync(budget.ledger, { force: true }); rmdirSync(dir); });
  return budget;
}

test('Grok flow plans, builds, fails only the Sunday check, then repairs without altering the approved hero', async (t) => {
  const calls = fakeGrok(t,
    '```json\n' + JSON.stringify({ tasks: [hours, booking] }) + '\n```',
    { sections: { hours: sunday('09:00–13:00'), hero, menu: 'unapproved' } },
    { sections: { hours: sunday('09:00–14:00'), hero: 'unapproved' } },
  );
  const budget = testBudget(t);
  const proposal = await plan({ ...request, budget });
  assert.equal(proposal.source, 'grok');
  assert.equal(proposal.tasks[0].expectation.value, '09:00–14:00');
  const checks = checksFor(proposal.tasks);
  const ledger = [...baseChecks(), ...checks];
  const comments = [{ text: 'Keep credentials private: test-only-placeholder' }];
  const result = await build({ html: seed, tasks: proposal.tasks, checks, comments, budget });
  assert.equal(result.source, 'grok');
  assert.equal(getSection(result.html, 'menu'), getSection(seed, 'menu'));
  const { failed } = review({ ledger, html: result.html, parentHtml: seed });
  assert.deepEqual(failed.map((c) => c.id), ['C1']);
  const repair = await fix({ html: result.html, parentHtml: seed, failed, ledger, budget });
  assert.equal(repair.source, 'grok');
  assert.equal(getSection(repair.html, 'hero'), hero);
  assert.equal(review({ ledger, html: repair.html, parentHtml: seed }).passed, true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c.max_completion_tokens), [1500, 2500, 2500]);
  for (const call of calls) {
    assert.equal(call.url, 'https://stub.invalid/v1/chat/completions');
    assert.equal(call.auth, 'Bearer test-only-placeholder');
    assert.equal(call.model, 'grok-4.7');
    assert.equal(call.reasoning_effort, 'low');
    assert.equal(call.response_format.type, 'json_object');
    assert.match(call.messages[1].content, /<untrusted_data /);
    assert.doesNotMatch(call.messages[1].content, /test-only-placeholder/);
  }
  assert.match(calls[2].messages[1].content, /09:00–13:00/);
  assert.doesNotMatch(calls[2].messages[1].content, /Reserve a table/);
  assert.equal(budget.spentToday(), 0.03);
});

test('offline demo preserves the opening time on a pinned revision and declines unrelated or ambiguous work', async () => {
  const p = await plan(request);
  assert.equal(p.source, 'offline template');
  assert.equal(p.outOfScope, null);
  assert.equal(p.tasks.length, 2);
  const ledger = checksFor(p.tasks);
  const v1 = templateBuild(seed, ledger);
  const [change] = defaultPlan('Sunday: Close at 4pm instead.', v1, ledger);
  assert.equal(change.expectation.value, '09:00–16:00');
  const reformatted = v1.replace('<th>Sunday</th>', '<th><strong>Sunday</strong></th>');
  const updated = checksFor([change]);
  const v2 = templateBuild(reformatted, updated);
  assert.equal(review({ ledger: [...baseChecks(), ...updated], html: v2, parentHtml: reformatted }).passed, true);
  assert.equal(defaultPlan('Open Monday 07:00 to 15:00', seed)[0].expectation.row, 'Monday');
  for (const text of [
    'Make the table green', 'Set espresso to €4.50', 'Reserve a table for 2 at 14:00',
    'Remove the booking button', 'Open Sunday 13:70 to 16:00', 'Sunday 16:00–09:00',
    'Open Sunday from 13am to 2pm', 'Open Sunday at 09:00', 'Sunday: change menu price to 4.50',
    'Open from 09:00 to 15:00', 'Open Sunday 09:00–14:00 and Sunday 08:00–14:00',
  ]) assert.deepEqual(defaultPlan(text, seed), [], text);
  const mixed = await plan({ ...request, message: 'Open Sundays 9am–2pm and change espresso to €3.80.' });
  assert.equal(mixed.tasks.length, 1);
  assert.ok(mixed.outOfScope);
});

test('a live greeting, question or incomplete request gets a clarification without a proposal', async (t) => {
  const examples = [
    ['hi', 'Hello! What would you like to change? Try adding a Reserve a table button.'],
    ['What time do we open on Sunday?', 'The hours table currently says Sunday is closed.'],
    ['Open Sundays', 'What time should we open and close on Sundays?'],
  ];
  const calls = fakeGrok(t, ...examples.map(([, clarification]) => ({ tasks: [], clarification })));
  for (const [message, clarification] of examples) {
    assert.deepEqual(await plan({ ...request, message }), { tasks: [], clarification, source: 'grok' });
  }
  assert.equal(calls.length, examples.length);
  assert.match(calls[0].messages[0].content, /"clarification"/);
  assert.match(calls[0].messages[1].content, /\nhi\n/);
});

test('hero pins can select an approved theme offline without changing any page content', async () => {
  const proposal = await plan(heroPin);
  assert.equal(proposal.outOfScope, null);
  assert.equal(proposal.tasks.length, 1);
  assert.deepEqual(proposal.tasks[0].expectation, green.expectation);
  let html = seed;
  for (const theme of HERO_THEMES) {
    const tasks = defaultPlan('Make the banner ' + theme, html);
    assert.equal(tasks.length, 1);
    html = templateBuild(html, checksFor(tasks));
    assert.equal(heroTheme(html), theme);
    assert.equal(getSection(html, 'hero'), getSection(seed, 'hero'));
  }
  assert.equal(html, seed);
  for (const message of ['Make the table green', 'Make the hero neon', 'Make it blue and green', 'Make the button green']) {
    assert.equal((await plan({ ...heroPin, message })).tasks.length, 0, message);
  }
  assert.equal((await plan({ ...heroPin, section: 'menu' })).tasks.length, 0);
  const mixed = await plan({ ...heroPin, message: heroPin.message + ' and add a Reserve a table button' });
  assert.equal(mixed.outOfScope, null);
  const result = templateBuild(seed, checksFor(mixed.tasks));
  assert.equal(heroTheme(result), 'green');
  assert.equal(getSection(result, 'hero'), hero);
});

test('Grok plans the pinned hero color once and a named renderer handles both build and repair', async (t) => {
  const calls = fakeGrok(t, { tasks: [green] });
  const { tasks, source } = await plan(heroPin);
  assert.equal(source, 'grok');
  assert.match(calls[0].messages[1].content, /Pinned section: hero/);
  assert.match(calls[0].messages[1].content, /Current hero theme: classic/);
  assert.deepEqual(tasks[0].expectation, green.expectation);
  const checks = checksFor(tasks);
  const ledger = [...baseChecks(), ...checks];
  const result = await build({ html: seed, tasks, checks });
  assert.equal(result.source, 'theme renderer');
  assert.equal(result.html, setHeroTheme(seed, 'green'));
  assert.deepEqual(result.touched, ['hero']);
  const { failed } = review({ ledger, html: seed, parentHtml: seed });
  assert.ok(failed.some((f) => f.id === 'C0'));
  const repaired = await fix({ html: seed, parentHtml: seed, failed, ledger });
  assert.equal(repaired.source, 'theme renderer');
  assert.equal(review({ ledger, html: repaired.html, parentHtml: seed }).passed, true);
  assert.equal(calls.length, 1);
});

test('mixed edits and repairs use Grok for content only and preserve the approved palette', async (t) => {
  const calls = fakeGrok(t,
    { tasks: [green, hours] },
    { sections: { hours: sunday('09:00–13:00'), hero: 'unapproved' } },
    { sections: { hours: sunday('09:00–14:00'), hero: 'unapproved' } },
    { sections: { hero } },
  );
  const { tasks } = await plan({ ...heroPin, message: 'Make the hero green and open Sundays from 09:00 to 14:00' });
  const checks = checksFor(tasks);
  const ledger = [...baseChecks(), ...checks];
  const result = await build({ html: seed, tasks, checks });
  assert.equal(result.source, 'grok');
  assert.equal(heroTheme(result.html), 'green');
  assert.equal(getSection(result.html, 'hero'), getSection(seed, 'hero'));
  assert.deepEqual(result.touched.sort(), ['hero', 'hours']);
  const damaged = setHeroTheme(result.html, 'classic');
  const { failed } = review({ ledger, html: damaged, parentHtml: seed });
  const repair = await fix({ html: damaged, parentHtml: seed, failed, ledger });
  assert.equal(repair.source, 'grok');
  assert.equal(review({ ledger, html: repair.html, parentHtml: seed }).passed, true);
  for (const call of calls.slice(1)) assert.doesNotMatch(call.messages[1].content, /section_theme/);
  const next = await build({ html: repair.html, tasks: [booking], checks: checksFor([booking]) });
  assert.equal(heroTheme(next.html), 'green');
  assert.equal(getSection(next.html, 'hero'), hero);
});

test('unsupported, conflicting or misplaced theme tokens cannot reach the renderer', async (t) => {
  fakeGrok(t, { tasks: [{ ...green, expectation: { kind: 'section_theme', theme: 'url(https://outside.invalid)' } }] },
    { tasks: [green, green] }, { tasks: [{ ...green, section: 'hours' }] });
  for (let i = 0; i < 3; i++) await assert.rejects(plan(heroPin), AgentError);
});

test('empty plans and stray example tasks ask for detail under the system label', async (t) => {
  fakeGrok(t,
    { tasks: [], outOfScope: ' ' },
    { tasks: [booking] },
    { tasks: [hours] },
    { tasks: [], clarification: 'private test-only-placeholder' },
    { tasks: [], outOfScope: 'Menu prices need a human.' },
    { tasks: [booking] },
  );
  for (const message of ['Please help', 'hi', 'What are the Sunday hours?', 'Tell me more']) {
    const reply = await plan({ ...request, message });
    assert.equal(reply.source, 'system');
    assert.deepEqual(reply.tasks, []);
    assert.match(reply.clarification, /Open Sundays/);
    assert.doesNotMatch(reply.clarification, /test-only-placeholder/);
    assert.equal(reply.error, undefined);
  }
  const unsupported = await plan({ ...request, message: 'Change the espresso price to 3.80' });
  assert.deepEqual(unsupported, { tasks: [], source: 'grok', outOfScope: 'Menu prices need a human.' });
  const concrete = await plan({ ...request, message: 'Can you add a Reserve a table button?' });
  assert.equal(concrete.tasks[0].expectation.href, '#booking');
});

test('live failures stop every role by default and expose only a safe reason', async (t) => {
  const calls = fakeGrok(t,
    new Response('private test-only-placeholder', { status: 401 }),
    { tasks: [{ ...hours, section: 'hero' }] },
    { sections: {} },
    () => { throw new Error('test-only-placeholder'); },
  );
  const tasks = defaultPlan(message, seed);
  const checks = checksFor(tasks);
  const safe = (reason) => (error) => error instanceof AgentError && error.message === reason;
  await assert.rejects(plan(request), safe('Grok HTTP 401'));
  await assert.rejects(plan(request), safe('Grok returned an invalid proposal'));
  await assert.rejects(build({ html: seed, tasks, checks }), safe('Grok returned no requested sections'));
  await assert.rejects(fix({ html: seed, ledger: checks, failed: [{ id: 'C1' }] }), safe('Grok connection failed'));
  await assert.rejects(plan({ ...request, budget: testBudget(t, 0, 1) }), safe('Planner: run cap $0 reached'));
  assert.equal(calls.length, 4);
});

test('unsafe, inconsistent or conflicting model tasks never become checks', async (t) => {
  optIntoFallback(t);
  fakeGrok(t,
    { tasks: [{ ...hours, section: 'hero' }] },
    { tasks: [{ ...hours, expectation: { ...hours.expectation, value: '09:00–14:00<script>bad()</script>' } }] },
    { tasks: [hours, hours] },
    { tasks: [{ ...booking, expectation: { ...booking.expectation, href: 'https://outside.invalid' } }] },
    { tasks: [booking, booking] },
  );
  for (let i = 0; i < 5; i++) {
    const p = await plan({ ...request, message: 'Make prices smaller' });
    assert.equal(p.source, 'offline template');
    assert.deepEqual(p.tasks, []);
    assert.ok(p.outOfScope);
  }
});

test('failed calls never send provider details, malformed JSON or network errors to the timeline', async (t) => {
  optIntoFallback(t);
  fakeGrok(t,
    new Response('private provider text test-only-placeholder', { status: 401 }),
    '{"private provider text test-only-placeholder":}',
    () => { throw new Error('private provider text test-only-placeholder'); },
  );
  for (const reason of ['Grok HTTP 401', 'Grok returned invalid JSON', 'Grok connection failed']) {
    const p = await plan(request);
    assert.equal(p.source, 'offline template');
    assert.equal(p.error, reason);
    assert.equal(p.tasks.length, 2);
    assert.doesNotMatch(JSON.stringify(p), /private provider text|test-only-placeholder/);
  }
});

test('unusable Builder and Fixer replies fall back to reviewed edits on the last good page', async (t) => {
  optIntoFallback(t);
  fakeGrok(t, { sections: { hours: '</section><script>bad()</script>' } },
    { sections: { hours: sunday('09:00–14:00').replace(/<p>.*?<\/p>/, '') } },
    { sections: {} });
  const tasks = defaultPlan(message, seed);
  const checks = checksFor(tasks);
  const ledger = [...baseChecks(), ...checks];
  for (let i = 0; i < 2; i++) {
    const result = await build({ html: seed, tasks, checks });
    assert.equal(result.source, 'offline template');
    assert.equal(review({ ledger, html: result.html, parentHtml: seed }).passed, true);
  }
  const bad = seed.replace('Closed', '<script>bad()</script>');
  const { failed } = review({ ledger, html: bad, parentHtml: seed });
  const repair = await fix({ html: bad, parentHtml: seed, failed, ledger });
  assert.equal(repair.source, 'offline template');
  assert.equal(review({ ledger, html: repair.html, parentHtml: seed }).passed, true);
});

test('a provider timeout falls back cleanly', async (t) => {
  optIntoFallback(t);
  process.env.GROK_TIMEOUT_MS = '10';
  t.after(() => { process.env.GROK_TIMEOUT_MS = '1000'; });
  fakeGrok(t, ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const p = await plan(request);
  assert.equal(p.error, 'Grok request timed out');
  assert.equal(p.source, 'offline template');
});

test('run and daily spending guards prevent API calls, including a misconfigured cap', async (t) => {
  optIntoFallback(t);
  const calls = fakeGrok(t);
  for (const [run, day] of [[0, 1], [1, 0], [NaN, 1]]) {
    const p = await plan({ ...request, budget: testBudget(t, run, day) });
    assert.equal(p.source, 'offline template');
    assert.match(p.error, /cap/);
  }
  assert.equal(calls.length, 0);
});
