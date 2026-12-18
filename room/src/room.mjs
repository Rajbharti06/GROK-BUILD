// The shared room: one café project, its versions, the check ledger, comments, approvals and the
// agent pipeline (Planner → Builder → Argus → Fixer). Every change is saved, logged and pushed.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Budget } from './budget.mjs';
import { redactDeep } from './redact.mjs';
import { findInstructions } from './untrusted.mjs';
import { baseChecks } from './checks.mjs';
import { getSection, rowText } from './html.mjs';
import { isMock, modelName } from './llm.mjs';
import { plan } from './agents/planner.mjs';
import { build } from './agents/builder.mjs';
import { review } from './agents/argus.mjs';
import { fix } from './agents/fixer.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEED = join(ROOT, 'room', 'seed', 'site.html');

export class HttpError extends Error {
  constructor(status, message, room) { super(message); this.status = status; this.room = room; }
}

export class Room {
  constructor(id = 'cafe', dataDir = join(ROOT, 'data')) {
    this.dir = join(dataDir, id);
    this.versionsDir = join(this.dir, 'versions');
    this.file = join(this.dir, 'room.json');
    this.listeners = new Set();
    this.budget = new Budget(this.dir, Number(process.env.BUDGET_RUN_USD || 2), Number(process.env.BUDGET_DAY_USD || 10));
    mkdirSync(this.versionsDir, { recursive: true });
    this.state = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : null;
    if (!this.state) this.reset();
    if (this.state.building) { this.state.building = false; this.state.waitingOn = 'lead'; } // crashed mid-build
  }

  // ------------------------------------------------------------ storage
  html(n) { return readFileSync(join(this.versionsDir, `v${n}.html`), 'utf8'); }

  reset() {
    rmSync(this.versionsDir, { recursive: true, force: true });
    mkdirSync(this.versionsDir, { recursive: true });
    writeFileSync(join(this.versionsDir, 'v0.html'), readFileSync(SEED, 'utf8'));
    this.state = {
      id: 'cafe', venue: 'Café Flora', clientName: process.env.CLIENT_NAME || 'Lena', leadName: process.env.LEAD_NAME || 'Raj',
      waitingOn: 'client', building: false, current: 0, model: isMock() ? 'offline template' : modelName(),
      brief: null,
      versions: [{ n: 0, parent: null, by: 'Seed', at: new Date().toISOString(), checks: {}, note: 'Original site' }],
      plan: null, checks: baseChecks(), nextCheck: 1, nextComment: 1,
      comments: [], approvals: [], activity: [],
    };
    this.log('System', 'Room ready. Sunday says Closed. Waiting on the client.', 'info');
    this.save();
  }

  save() {
    writeFileSync(this.file, JSON.stringify(this.state, null, 2));
    const snapshot = this.snapshot();
    for (const fn of this.listeners) fn(snapshot);
  }

  snapshot() { return redactDeep(this.state); }

  log(agent, text, tone = 'info', extra = {}) {
    const ev = { at: new Date().toISOString(), agent, text, tone, ...extra };
    this.state.activity.push(ev);
    if (this.state.activity.length > 200) this.state.activity.shift();
    appendFileSync(join(this.dir, 'timeline.jsonl'), JSON.stringify(redactDeep(ev)) + '\n');
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // ------------------------------------------------------------ guards
  /**
   * Stale-action guard (Grok Build, GitHub issue #3).
   * approve_version / approve_plan / dispatch_comment require seenVersion === current.
   * A missing seenVersion counts as stale. Comments on older versions stay allowed.
   */
  staleGuard(action) {
    const guarded = action.type === 'approve_version' || action.type === 'approve_plan' || action.type === 'dispatch_comment';
    if (!guarded) return;
    if (Number(action.seenVersion) !== this.state.current) {
      throw new HttpError(409, `There's a newer version (v${this.state.current}). Review it first.`, this.snapshot());
    }
  }

  busyGuard() {
    if (this.state.building) throw new HttpError(409, 'A build is already running.', this.snapshot());
  }

  // ------------------------------------------------------------ actions
  async act(action) {
    const s = this.state;
    const by = String(action.by || '').slice(0, 40);
    this.staleGuard(action);
    switch (action.type) {
      case 'request': {
        this.busyGuard();
        const text = String(action.text || '').trim().slice(0, 600);
        if (!text) throw new HttpError(400, 'Write what you want changed.');
        s.brief = { text, by: by || s.clientName, at: new Date().toISOString() };
        this.log('Client', text, 'info', { by: s.brief.by });
        this.flagInjection('request', text);
        this.runPlanner(text, null); // async: progress arrives over SSE
        return;
      }
      case 'edit_plan': {
        const t = s.plan?.tasks?.find((x) => x.id === action.taskId);
        if (!t || s.plan.status !== 'proposed') throw new HttpError(400, 'No proposed task to edit.');
        if (action.value && t.expectation.kind === 'text_in_section') {
          const v = String(action.value).replace(/\s*[-—]\s*/, '–').trim();
          if (!/^\d{2}:\d{2}–\d{2}:\d{2}$/.test(v)) throw new HttpError(400, 'Use HH:MM–HH:MM, e.g. 09:00–16:00.');
          t.expectation.value = v;
          t.text = `${t.expectation.row}: ${v}`;
          this.log('Lead', `Changed ${t.expectation.row} to ${v}`, 'info');
        }
        this.save();
        return;
      }
      case 'approve_plan': {
        this.busyGuard();
        if (s.plan?.status !== 'proposed' && s.plan?.status !== 'failed') throw new HttpError(400, 'There is no plan to approve.');
        s.plan.reviewer = String(action.reviewer || s.clientName).slice(0, 40);
        if (s.plan.status === 'proposed') this.lockChecks(s.plan);
        s.plan.status = 'approved';
        s.plan.approvedBy = by || s.leadName;
        this.log('Lead', `Approved the plan. Reviewer: ${s.plan.reviewer}.`, 'info');
        this.runBuild(); // async on purpose: the response returns now, progress arrives over SSE
        return;
      }
      case 'comment': {
        const version = Number(action.version);
        if (!s.versions.some((v) => v.n === version)) throw new HttpError(400, 'Unknown version.');
        const text = String(action.text || '').trim().slice(0, 400);
        if (!text) throw new HttpError(400, 'Write a comment.');
        const section = ['hero', 'hours', 'menu', 'booking'].includes(action.section) ? action.section : 'hours';
        const k = { id: `K${s.nextComment++}`, version, section, row: action.row ? String(action.row).slice(0, 20) : null,
          text, by: by || s.clientName, at: new Date().toISOString(), status: 'open' };
        s.comments.push(k);
        s.waitingOn = 'lead';
        this.log('Client', `Commented on v${version}${k.row ? ` · ${k.row}` : ` · #${section}`}: "${text}"`, 'info');
        this.flagInjection(k.id, text);
        this.save();
        return;
      }
      case 'dispatch_comment': {
        this.busyGuard();
        const k = s.comments.find((c) => c.id === action.commentId && c.status === 'open');
        if (!k) throw new HttpError(400, 'No open comment with that id.');
        k.status = 'dispatched';
        this.log('Lead', `Dispatched ${k.id} to the agents`, 'info');
        const context = k.row ? `${k.row}: ${k.text}` : k.text;
        (async () => {
          await this.runPlanner(context, k.id);
          if (s.plan?.status === 'proposed' && s.plan.forComment === k.id) {
            s.plan.reviewer = s.clientName;
            this.lockChecks(s.plan);
            s.plan.status = 'approved';
            s.plan.approvedBy = by || s.leadName;
            await this.runBuild();
          }
        })();
        return;
      }
      case 'approve_version': {
        this.busyGuard();
        const n = Number(action.version);
        const v = s.versions.find((x) => x.n === n);
        if (!v || n === 0) throw new HttpError(400, 'Pick a built version to approve.');
        const failing = Object.entries(v.checks).filter(([, st]) => st !== 'pass');
        if (failing.length) throw new HttpError(400, `v${n} has failing checks: ${failing.map(([id]) => id).join(', ')}`);
        s.approvals.push({ version: n, by: by || s.clientName, at: new Date().toISOString() });
        s.waitingOn = 'nobody';
        this.log('Client', `Approved v${n}. Nothing was published: this records the decision.`, 'ok');
        this.save();
        return;
      }
      case 'retry': {
        this.busyGuard();
        if (s.plan?.status !== 'failed') throw new HttpError(400, 'Nothing to retry.');
        s.plan.status = 'approved';
        this.log('Lead', 'Retry', 'info');
        this.runBuild();
        return;
      }
      case 'reset': {
        this.busyGuard();
        this.reset();
        return;
      }
      default:
        throw new HttpError(400, `Unknown action ${action.type}`);
    }
  }

  flagInjection(source, text) {
    const flags = findInstructions(text);
    if (flags.length) this.log('Argus', `Treating ${source} as data only. It contains instruction-like text ("${flags[0]}").`, 'bad');
  }

  // ------------------------------------------------------------ agents
  async runPlanner(message, commentId) {
    const s = this.state;
    s.waitingOn = 'agents';
    s.building = true;
    this.log('Planner', 'Reading the request and the current page…', 'info');
    this.save();
    try {
      const html = this.html(s.current);
      const out = await plan({ message, html, ledger: s.checks, budget: this.budget });
      if (out.error && !isMock()) this.log('System', `Grok unavailable (${out.error.slice(0, 120)}); used the offline template`, 'bad');
      if (out.outOfScope) this.log('Planner', `Needs a human: ${out.outOfScope}`, 'bad', { source: out.source });
      if (!out.tasks.length) {
        const k = commentId && s.comments.find((c) => c.id === commentId);
        if (k) k.status = 'open';
        s.plan = null;
        s.waitingOn = 'lead';
        return;
      }
      s.plan = { status: 'proposed', tasks: out.tasks, source: out.source, outOfScope: out.outOfScope || null, forComment: commentId, at: new Date().toISOString() };
      this.log('Planner', `Proposed ${out.tasks.length} task${out.tasks.length > 1 ? 's' : ''}: ${out.tasks.map((t) => t.text).join(' · ')}`, 'ok', { source: out.source });
      s.waitingOn = 'lead';
    } catch (e) {
      s.waitingOn = 'lead';
      this.log('System', `Planner error: ${e.message}`, 'bad');
    } finally {
      s.building = false;
      this.save();
    }
  }

  /** Approved tasks become checks in the ledger. A new time for the same day supersedes the old check. */
  lockChecks(p) {
    const s = this.state;
    p.checkIds = [];
    for (const t of p.tasks) {
      const e = t.expectation;
      const id = `C${s.nextCheck++}`;
      const check = { id, from: p.forComment ? `comment ${p.forComment}` : `task ${t.id}`, label: t.label || t.text,
        kind: e.kind, section: t.section, expect: { ...e }, status: 'pending', lastRun: null };
      delete check.expect.kind;
      const old = s.checks.find((c) => !c.supersededBy && c.kind === check.kind && c.section === check.section &&
        (check.kind === 'text_in_section' ? c.expect.row === check.expect.row : c.expect.href === check.expect.href));
      if (old) {
        old.supersededBy = id;
        check.supersedes = old.id;
        if (check.kind === 'text_in_section') check.change = { from: old.expect.value, to: check.expect.value };
        if (check.kind === 'link_target_exists' && old.expect.label === check.expect.label) {
          // same link asked again: keep the old check instead of duplicating it
          delete old.supersededBy; s.nextCheck--; p.checkIds.push(old.id); continue;
        }
      }
      s.checks.push(check);
      p.checkIds.push(id);
    }
  }

  async runBuild() {
    const s = this.state;
    s.building = true;
    s.waitingOn = 'agents';
    this.budget.startRun();
    this.save();
    try {
      const parentN = s.current;
      const parentHtml = this.html(parentN);
      const active = s.checks.filter((c) => !c.supersededBy);
      const targets = active.filter((c) => s.plan.checkIds?.includes(c.id));
      const openComments = s.comments.filter((k) => k.status === 'dispatched');

      this.log('Builder', `Editing ${[...new Set(targets.map((c) => '#' + c.section))].join(' and ') || 'the page'} from v${parentN}…`, 'info');
      this.save();
      const b = await build({ html: parentHtml, tasks: s.plan.tasks, checks: targets, comments: openComments, budget: this.budget });
      this.log('Builder', `Rewrote ${b.touched.map((x) => '#' + x).join(', ')}`, 'ok', { source: b.source });
      if (b.error && !isMock()) this.log('System', `Grok unavailable (${b.error.slice(0, 120)}); used the offline template`, 'bad');

      let candidate = b.html;
      let r = review({ ledger: s.checks, html: candidate, parentHtml });
      this.logReview(r);
      this.save();

      if (!r.passed) {
        this.log('Fixer', `Repairing ${r.failed.map((f) => f.id).join(', ')} only…`, 'info');
        this.save();
        const f = await fix({ html: candidate, parentHtml, failed: r.failed, ledger: s.checks, budget: this.budget });
        candidate = f.html;
        this.log('Fixer', 'Sent a repair to Argus', 'ok', { source: f.source });
        r = review({ ledger: s.checks, html: candidate, parentHtml });
        this.logReview(r);
      }

      if (!r.passed) {
        s.plan.status = 'failed';
        s.waitingOn = 'lead';
        s.lastFailure = { at: new Date().toISOString(), checks: r.failed };
        this.log('System', `Build blocked. v${parentN} stays live. The lead can retry.`, 'bad');
        return;
      }

      const n = s.versions.length;
      writeFileSync(join(this.versionsDir, `v${n}.html`), candidate);
      const checks = Object.fromEntries(r.checks.map((c) => [c.id, c.status]));
      s.versions.push({ n, parent: parentN, by: 'Builder', source: b.source, at: new Date().toISOString(), tasks: s.plan.tasks.map((t) => t.text), checks,
        forComment: s.plan.forComment || null });
      for (const c of s.checks) {
        const res = r.checks.find((x) => x.id === c.id);
        if (res) { c.status = res.status; c.message = res.message; c.lastRun = n; }
      }
      for (const k of openComments) { k.status = 'resolved'; k.resolvedIn = n; }
      s.current = n;
      s.plan.status = 'built';
      s.plan.version = n;
      s.lastFailure = null;
      s.waitingOn = 'client';
      this.log('System', `v${n} is ready for ${s.plan.reviewer || s.clientName} to review`, 'ok');
    } catch (e) {
      if (s.plan) s.plan.status = 'failed';
      s.waitingOn = 'lead';
      this.log('System', `Build error: ${e.message}`, 'bad');
    } finally {
      s.building = false;
      this.save();
    }
  }

  logReview(r) {
    for (const c of r.checks) {
      const check = this.state.checks.find((x) => x.id === c.id);
      this.log('Argus', `${c.id} ${check?.label || ''}: ${c.message}`, c.status === 'pass' ? 'ok' : 'bad');
    }
  }

  /** Text of a row on a version, used by the UI for "Sunday · 14:00 → 16:00". */
  row(n, day) { return rowText(getSection(this.html(n), 'hours'), day); }
}
