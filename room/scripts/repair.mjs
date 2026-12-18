// Deliberately seed one broken check to exercise Fixer even if Builder is correct.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fix } from '../src/agents/fixer.mjs';
import { review } from '../src/agents/argus.mjs';
import { Budget } from '../src/budget.mjs';
import { baseChecks } from '../src/checks.mjs';
import { getSection, setSection } from '../src/html.mjs';
import { agentSource, isMock } from '../src/llm.mjs';

const live = process.argv[2] === '--live';
if (process.argv.slice(2).length > Number(live)) throw new Error('Usage: node room/scripts/repair.mjs [--live]');
const config = fileURLToPath(new URL('../../.env', import.meta.url));
if (live && existsSync(config)) process.loadEnvFile(config);
process.env.MOCK = String(!live);
if (live && isMock()) throw new Error('Live repair requires DISPATCH_BUILD_KEY or XAI_API_KEY');

const seed = readFileSync(new URL('../seed/site.html', import.meta.url), 'utf8');
const hero = getSection(seed, 'hero') + '<a href="#booking">Reserve a table</a>';
const parentHtml = setSection(seed, 'hero', hero).replace('Closed', '09:00–14:00');
const html = parentHtml.replace('09:00–14:00', '09:00–13:00');
const ledger = [
  ...baseChecks(),
  { id: 'C2', kind: 'link_target_exists', section: 'hero', expect: { href: '#booking', label: 'Reserve a table' } },
  { id: 'C3', kind: 'text_in_section', section: 'hours', expect: { row: 'Sunday', value: '09:00–16:00' } },
];
const { failed } = review({ ledger, html, parentHtml });
assert.deepEqual(failed.map((c) => c.id), ['C3']);
console.log('Argus found one failure.', failed[0].message);
const dir = mkdtempSync(join(tmpdir(), 'dispatch-repair-'));
try {
  const budget = new Budget(dir, Number(process.env.BUDGET_RUN_USD || 2), Number(process.env.BUDGET_DAY_USD || 10));
  const result = await fix({ html, parentHtml, failed, ledger, budget });
  assert.equal(result.source, agentSource(), 'Unexpected provider fallback');
  assert.equal(getSection(result.html, 'hero'), hero);
  const reviewResult = review({ ledger, html: result.html, parentHtml });
  assert.ok(reviewResult.passed);
  console.log('Fixer (' + result.source + ') repaired Sunday in one attempt. Booking banner unchanged.');
  console.log('Argus passed all ' + reviewResult.checks.length + ' checks.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
