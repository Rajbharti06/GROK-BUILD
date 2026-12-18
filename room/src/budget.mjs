// Preflight spending guard, adapted from Onceshot (src/core/budget.ts) by its author.
// The provider reports actual cost after generation, including variable reasoning costs.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export class BudgetExceeded extends Error {}

export class Budget {
  constructor(dir, perRunUsd = 2, perDayUsd = 10) {
    // Fail closed on a malformed cap instead of silently disabling the limit via NaN.
    this.perRunUsd = Number.isFinite(perRunUsd) && perRunUsd > 0 ? perRunUsd : 0;
    this.perDayUsd = Number.isFinite(perDayUsd) && perDayUsd > 0 ? perDayUsd : 0;
    this.ledger = join(dir, 'spend.jsonl');
    this.spentThisRun = 0;
  }

  startRun() { this.spentThisRun = 0; }

  spentToday() {
    if (!existsSync(this.ledger)) return 0;
    const today = new Date().toISOString().slice(0, 10);
    return readFileSync(this.ledger, 'utf8').split('\n').filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.day === today)
      .reduce((a, e) => {
        if (!Number.isFinite(e.usd) || e.usd < 0) throw new BudgetExceeded('Invalid spending record');
        return a + e.usd;
      }, 0);
  }

  reserve(usd, what) {
    if (usd <= 0) return;
    if (this.spentThisRun + usd > this.perRunUsd) {
      throw new BudgetExceeded(`${what}: run cap $${this.perRunUsd} reached`);
    }
    if (this.spentToday() + usd > this.perDayUsd) {
      throw new BudgetExceeded(`${what}: daily cap $${this.perDayUsd} reached`);
    }
  }

  record(usd, what, provider) {
    if (usd <= 0) return;
    this.spentThisRun += usd;
    mkdirSync(dirname(this.ledger), { recursive: true });
    appendFileSync(this.ledger, JSON.stringify({ day: new Date().toISOString().slice(0, 10), ts: new Date().toISOString(), usd, what, provider }) + '\n');
  }
}
