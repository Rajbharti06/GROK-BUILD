// Node host for the shared workflow. Paths, provider credentials and file
// access belong to this server and are never needed by the browser host.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Budget } from './budget.mjs';
import { redactDeep } from './redact.mjs';
import { findInstructions } from './untrusted.mjs';
import { RoomCore, HttpError } from './core.mjs';
import { fallbackReason, isMock } from './llm.mjs';
import { getUpload, clearUploads, storeIllustration } from './uploads.mjs';
import { illustrate } from './illustration.mjs';

export { HttpError };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEED = join(ROOT, 'room', 'seed', 'site.html');

export class Room extends RoomCore {
  constructor(id = 'cafe', dataDir = join(ROOT, 'data')) {
    super({ clientName: process.env.CLIENT_NAME || undefined, leadName: process.env.LEAD_NAME || undefined });
    this.dir = join(dataDir, id);
    this.versionsDir = join(this.dir, 'versions');
    this.file = join(this.dir, 'room.json');
    this.budget = new Budget(this.dir, Number(process.env.BUDGET_RUN_USD || 2), Number(process.env.BUDGET_DAY_USD || 10));
    mkdirSync(this.versionsDir, { recursive: true });
    this.state = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : null;
    if (!this.state) this.reset();
    else this.restore();
  }

  // ------------------------------------------------------------ storage
  html(n) { return readFileSync(join(this.versionsDir, `v${n}.html`), 'utf8'); }

  writeVersion(n, html) {
    writeFileSync(join(this.versionsDir, `v${n}.html`), html);
  }

  resetStorage() {
    clearUploads(this.dir);
    rmSync(this.versionsDir, { recursive: true, force: true });
    mkdirSync(this.versionsDir, { recursive: true });
    return readFileSync(SEED, 'utf8');
  }

  persist() {
    const next = this.file + '.tmp';
    writeFileSync(next, JSON.stringify(this.state, null, 2));
    renameSync(next, this.file);
  }

  appendLog(event) {
    appendFileSync(join(this.dir, 'timeline.jsonl'), JSON.stringify(event) + '\n');
  }

  attachment(id) {
    if (id == null) return undefined;
    const item = getUpload(this.dir, id);
    if (!item) throw new HttpError(400, 'This file is unavailable. Attach it again.');
    return item;
  }

  async generate(action) {
    this.busyGuard();
    if (isMock()) throw new HttpError(503, 'Illustrations need a live Grok connection. You can still upload a file.');
    const text = typeof action?.text === 'string' && redactDeep(action).text.trim().slice(0, 600);
    if (!text || findInstructions(text).length) throw new HttpError(400, 'Describe just the scene you want illustrated.');
    this.generating = true;
    try {
      // A draft is private to the picker until the user sends it. Keep the
      // daily ledger shared without resetting the budget for an open proposal.
      const budget = new Budget(this.dir, this.budget.perRunUsd, this.budget.perDayUsd);
      const svg = await illustrate(text, budget).catch((err) => {
        throw new HttpError(502, fallbackReason(err) + '. Try a shorter scene description or upload a file.');
      });
      return storeIllustration(this.dir, svg);
    } finally { this.generating = false; }
  }
}
