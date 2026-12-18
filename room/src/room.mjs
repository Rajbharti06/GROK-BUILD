// The shared room: one café project, its versions, the check ledger, comments, approvals and the
// agent pipeline (Planner → Builder → Argus → Fixer). Every change is saved, logged and pushed.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Budget } from './budget.mjs';
import { redactDeep } from './redact.mjs';
import { findInstructions } from './untrusted.mjs';
import { readHistory } from './history.mjs';
import { historyRequest } from './memory.mjs';
import { baseChecks } from './checks.mjs';
import { getSection, normalizeHours, rowText } from './html.mjs';
import { fallbackReason, isMock, modelName } from './llm.mjs';
import { plan, mediaHint, wantsMedia } from './agents/planner.mjs';
import { getUpload, clearUploads, storeIllustration } from './uploads.mjs';
import { illustrate } from './illustration.mjs';
import { build } from './agents/builder.mjs';
import { review } from './agents/argus.mjs';
import { fix } from './agents/fixer.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEED = join(ROOT, 'room', 'seed', 'site.html');
const OFFLINE = 'offline template';
const configuredModel = () => isMock() ? OFFLINE : modelName();
// Keep numeric strings compatible without treating null, false or [] as v0.
const versionNumber = (value) => typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN;
// The same page can have multiple proposals and edits, even in one millisecond.
const planTime = (previous) => new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();

const defaultCaption = (file, section = 'hero') => !file ? '' : section === 'hero' && file.kind !== 'file'
  ? 'Use this as the banner' : 'For the lead to review';
const withReply = (item, reply) => [...(item.turns || []), { request: item.text, reply }].slice(-3);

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
    else this.restore();
  }

  // ------------------------------------------------------------ storage
  html(n) { return readFileSync(join(this.versionsDir, `v${n}.html`), 'utf8'); }

  memory(pin) {
    const s = this.state;
    const history = readHistory(s.versions, (n) => this.html(n));
    return { current: s.current, history, pinVersion: pin?.version, turns: (pin || s.brief)?.turns };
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

  restore() {
    const s = this.state;
    const interrupted = s.building;
    s.model = configuredModel();
    // Older rooms persisted new checks before the candidate passed. Unwind
    // unbuilt replacements, newest first, leaving the last good ledger intact.
    const abandoned = new Set();
    for (const c of [...s.checks].reverse()) {
      if (abandoned.has(c.supersededBy)) delete c.supersededBy;
      if (!c.supersededBy && c.status === 'pending' && c.lastRun == null) abandoned.add(c.id);
    }
    s.checks = s.checks.filter((c) => !abandoned.has(c.id));
    if (interrupted) {
      if (s.plan?.status === 'approved') {
        s.plan.status = 'failed';
        s.plan.at = planTime(s.plan.at);
      } else s.plan = null;
      s.lastFailure = null;
      s.building = false;
      s.waitingOn = 'lead';
      this.log('System', 'Work was interrupted. The last saved version is unchanged.', 'bad');
    }
    // Older builds rejected photos outright. Keep the existing request and
    // show the upload path without dispatching or selecting an image for it.
    for (const k of s.comments) {
      if (k.status === 'open' && k.needsHuman && !k.attachment && k.section === 'hero' && wantsMedia(k.text)
          && /unsupported|isn.t supported|not supported|can.t replace/i.test(k.needsHuman)) {
        k.needsHuman = mediaHint(isMock());
        if (s.plannerReply?.forComment === k.id) s.plannerReply.text = k.needsHuman;
      }
    }
    this.reopenPins(s.plan?.status === 'failed' ? s.plan.forComment : null);
    // Upgrade a still-unanswered pre-history question only when the saved
    // versions contain its answer. Never send or approve anything at startup.
    const reply = s.plannerReply;
    const pin = reply?.kind === 'clarify' && !reply.usedHistory &&
      s.comments.find((k) => k.id === reply.forComment && k.status === 'open' && k.needsHuman);
    if (pin && historyRequest(pin.text, this.memory(pin), pin.section)?.field) {
      pin.turns = withReply(pin, reply.text);
      delete pin.needsHuman;
      s.plannerReply = null;
      this.log('System', `Version history is available for ${pin.id}. Ready for lead review.`);
      this.save();
    } else if (interrupted) this.save();
  }

  reset() {
    clearUploads(this.dir);
    rmSync(this.versionsDir, { recursive: true, force: true });
    mkdirSync(this.versionsDir, { recursive: true });
    writeFileSync(join(this.versionsDir, 'v0.html'), readFileSync(SEED, 'utf8'));
    this.state = {
      id: 'cafe', venue: 'Café Flora', clientName: process.env.CLIENT_NAME || 'Lena', leadName: process.env.LEAD_NAME || 'Raj',
      waitingOn: 'client', building: false, current: 0, model: configuredModel(),
      brief: null, plannerReply: null,
      versions: [{ n: 0, parent: null, by: 'Seed', at: new Date().toISOString(), checks: {}, note: 'Original site' }],
      plan: null, checks: baseChecks(), nextCheck: 1, nextComment: 1,
      comments: [], approvals: [], activity: [],
    };
    this.log('System', 'Room ready. Sunday says Closed. Waiting on the client.', 'info');
    this.save();
  }

  save() {
    const next = this.file + '.tmp';
    writeFileSync(next, JSON.stringify(this.state, null, 2));
    renameSync(next, this.file);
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
    if (this.generating) throw new HttpError(409, 'Wait for the illustration to finish.', this.snapshot());
    if (this.state.building) throw new HttpError(409, 'A build is already running.', this.snapshot());
  }

  planGuard(action) {
    this.busyGuard();
    const s = this.state;
    // Older clients only send seenVersion. A proposal can change without a new page version.
    if ((action.seenVersion !== undefined && action.seenVersion !== s.current) ||
        (action.seenPlan !== undefined && action.seenPlan !== s.plan?.at)) {
      throw new HttpError(409, 'The plan changed. Review it first.', this.snapshot());
    }
  }

  // ------------------------------------------------------------ actions
  async act(action) {
    if (typeof action?.type !== 'string') throw new HttpError(400, 'Specify an action.');
    // Strip accidental credentials before storage, logging, truncation or sending prompts.
    action = redactDeep(action);
    if (action.seenVersion !== undefined) action = { ...action, seenVersion: versionNumber(action.seenVersion) };
    const s = this.state;
    const by = String(action.by || '').slice(0, 40);
    this.staleGuard(action);
    switch (action.type) {
      case 'request': {
        this.busyGuard();
        const attachment = this.attachment(action.attachmentId);
        const text = String(action.text || '').trim().slice(0, 600) || defaultCaption(attachment);
        if (!text) throw new HttpError(400, 'Write what you want changed.');
        const turns = s.brief && s.plannerReply?.kind === 'clarify' && !s.plannerReply.forComment
          ? withReply(s.brief, s.plannerReply.text) : [];
        s.brief = { text, attachment, by: by || s.clientName, at: new Date().toISOString(), ...(turns.length ? { turns } : {}) };
        this.log('Client', text, 'info', { by: s.brief.by });
        this.flagInjection('request', text);
        this.runPlanner(text, null); // async: progress arrives over SSE
        return;
      }
      case 'edit_plan': {
        this.planGuard(action);
        const t = s.plan?.tasks?.find((x) => x.id === action.taskId);
        if (!t || s.plan.status !== 'proposed') throw new HttpError(400, 'No proposed task to edit.');
        if (t.restore) throw new HttpError(400, 'A restore uses the saved value. Request a new change to edit it.');
        if (t.expectation.kind !== 'text_in_section') throw new HttpError(400, 'Only opening hours can be edited.');
        const v = typeof action.value === 'string' && normalizeHours(action.value);
        if (!v) {
          throw new HttpError(400, 'Enter opening and closing times on the same day, e.g. 09:00–16:00.');
        }
        if (v === t.expectation.value) return;
        t.expectation.value = v;
        t.text = `${t.expectation.row}: ${v}`;
        s.plan.at = planTime(s.plan.at);
        this.log('Lead', `Changed ${t.expectation.row} to ${v}`, 'info');
        this.save();
        return;
      }
      case 'approve_plan': {
        this.planGuard(action);
        if (s.plan?.status !== 'proposed' && s.plan?.status !== 'failed') throw new HttpError(400, 'There is no plan to approve.');
        if (s.plan.status === 'failed') this.budget.startRun();
        s.plan.reviewer = String(action.reviewer || s.clientName).slice(0, 40);
        s.plan.status = 'approved';
        s.plan.approvedBy = by || s.leadName;
        this.log('Lead', `Approved the plan. Reviewer: ${s.plan.reviewer}.`, 'info');
        this.runBuild(); // async on purpose: the response returns now, progress arrives over SSE
        return;
      }
      case 'comment': {
        const version = versionNumber(action.version);
        if (!s.versions.some((v) => v.n === version)) throw new HttpError(400, 'Unknown version.');
        const attachment = this.attachment(action.attachmentId);
        const text = String(action.text || '').trim().slice(0, 400) || defaultCaption(attachment, action.section);
        if (!text) throw new HttpError(400, 'Write a comment.');
        const section = ['hero', 'hours', 'menu', 'booking'].includes(action.section) ? action.section : 'hours';
        const k = { id: `K${s.nextComment++}`, version, section, row: action.row ? String(action.row).slice(0, 20) : null,
          text, attachment, by: by || s.clientName, at: new Date().toISOString(), status: 'open' };
        s.comments.push(k);
        if (!s.building) s.waitingOn = 'lead';
        this.log('Client', `Commented on v${version}${k.row ? ` · ${k.row}` : ` · #${section}`}: "${text}"`, 'info');
        this.flagInjection(k.id, text);
        this.save();
        return;
      }
      case 'edit_comment': {
        this.busyGuard();
        const k = s.comments.find((c) => c.id === action.commentId);
        if (!k || k.status !== 'open' || !k.needsHuman) {
          throw new HttpError(409, 'This pin has already changed. Review it first.', this.snapshot());
        }
        const attachment = action.attachmentId === undefined ? k.attachment : this.attachment(action.attachmentId);
        const text = (typeof action.text === 'string' ? action.text.trim().slice(0, 400) : '') || defaultCaption(attachment, k.section);
        const normalize = (v) => v.trim().replace(/\s+/g, ' ').toLowerCase();
        if (!text || (normalize(text) === normalize(k.text) && attachment?.id === k.attachment?.id)) throw new HttpError(400, 'Revise the request before saving it.');
        k.turns = withReply(k, k.needsHuman);
        k.text = text;
        k.attachment = attachment;
        delete k.needsHuman;
        if (s.plannerReply?.forComment === k.id) s.plannerReply = null;
        s.waitingOn = 'lead';
        this.log(by === s.leadName ? 'Lead' : 'Client', `Revised ${k.id}: "${text}"`, 'info', { by: by || k.by });
        this.flagInjection(k.id, text);
        this.save();
        return;
      }
      case 'dispatch_comment': {
        this.busyGuard();
        const k = s.comments.find((c) => c.id === action.commentId && c.status === 'open');
        if (!k) throw new HttpError(400, 'No open comment with that id.');
        if (k.needsHuman) throw new HttpError(409, 'Revise this pin before sending it again.', this.snapshot());
        if ((action.seenText !== undefined && action.seenText !== k.text) ||
            (action.seenAttachmentId !== undefined && action.seenAttachmentId !== (k.attachment?.id ?? null))) {
          throw new HttpError(409, 'This pin changed. Review it first.', this.snapshot());
        }
        if (k.attachment) this.attachment(k.attachment.id);
        k.status = 'dispatched';
        this.log('Lead', `Dispatched ${k.id} to the agents`, 'info');
        const context = k.row ? `${k.row}: ${k.text}` : k.text;
        this.runPlanner(context, k.id, by || s.leadName);
        return;
      }
      case 'approve_version': {
        this.busyGuard();
        const n = versionNumber(action.version);
        const v = s.versions.find((x) => x.n === n);
        if (!v || n === 0) throw new HttpError(400, 'Pick a built version to approve.');
        if (n !== s.current) throw new HttpError(409, `There's a newer version (v${s.current}). Review it first.`, this.snapshot());
        if (s.lastFailure || (s.plan && (s.plan.status !== 'built' || s.plan.version !== n))) {
          throw new HttpError(409, 'Finish the current plan before signing off.', this.snapshot());
        }
        const active = s.checks.filter((c) => !c.supersededBy);
        if (!active.length || active.some((c) => c.lastRun !== n || c.status !== 'pass' || v.checks?.[c.id] !== 'pass') ||
            Object.values(v.checks).some((status) => status !== 'pass')) {
          throw new HttpError(400, `v${n} must pass all checks before sign-off.`);
        }
        if (s.approvals.some((a) => a.version === n)) return;
        // A pin is anchored to the page the client saw. It can only be
        // approved with the later version that actually includes the change.
        // Leave prior approvals idempotent and older, unrelated pins alone.
        const pending = s.comments.find((k) => k.version === n && k.status !== 'resolved');
        if (pending) throw new HttpError(409, `${pending.id} is still pending on v${n}. Build the change before approving the new version.`, this.snapshot());
        s.approvals.push({ version: n, by: by || s.clientName, at: new Date().toISOString() });
        s.waitingOn = s.comments.some((k) => k.status === 'open') ? 'lead' : 'nobody';
        this.log('Client', `Approved v${n}${v.forComment ? ' for ' + v.forComment : ''}. This records the decision without publishing.`, 'ok');
        this.save();
        return;
      }
      case 'retry': {
        this.planGuard(action);
        if (s.plan?.status !== 'failed') throw new HttpError(400, 'Nothing to retry.');
        this.budget.startRun();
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
  reopenPins(except) {
    for (const k of this.state.comments) {
      if (k.status === 'dispatched' && k.id !== except) k.status = 'open';
    }
  }

  recordFallback(out) {
    if (out.source !== OFFLINE) return;
    this.state.model = OFFLINE;
    if (out.error && !isMock()) this.log('System', `Grok unavailable (${out.error.slice(0, 120)}). Used the offline template.`, 'bad');
  }

  async runPlanner(message, commentId, dispatchedBy) {
    const s = this.state;
    const previous = s.plan?.at;
    this.reopenPins(commentId);
    this.budget.startRun();
    s.model = configuredModel();
    s.plannerReply = null;
    s.plan = null;
    s.lastFailure = null;
    s.waitingOn = 'agents';
    s.building = true;
    this.log('Planner', 'Reading the request and the current page…', 'info');
    this.save();
    try {
      const html = this.html(s.current);
      const pin = s.comments.find((k) => k.id === commentId);
      const attachment = (pin || s.brief)?.attachment;
      const out = await plan({ message, attachment, section: pin?.section, memory: this.memory(pin), html, ledger: s.checks, budget: this.budget });
      const attribution = pin ? { source: out.source, forComment: pin.id } : { source: out.source };
      this.recordFallback(out);
      if (out.clarification && !out.tasks.length && !out.outOfScope) {
        s.plannerReply = { kind: 'clarify', text: out.clarification, ...attribution, ...(pin ? { usedHistory: true } : {}) };
        this.log('Planner', out.clarification, 'info', attribution);
      }
      if (out.outOfScope) this.log('Planner', `Needs a human: ${out.outOfScope}`, 'bad', attribution);
      if (pin && (out.outOfScope || !out.tasks.length)) {
        pin.needsHuman = out.outOfScope || out.clarification || 'Add more detail to this pin.';
      }
      // Only a human can decide which parts of a mixed request to approve.
      // A dispatch must never mark an unsupported part of a pin as resolved.
      if (out.tasks.length && !(commentId && out.outOfScope)) {
        s.plan = { status: 'proposed', tasks: out.tasks, source: out.source, outOfScope: out.outOfScope || null, forComment: commentId, at: planTime(previous) };
        this.log('Planner', `Proposed ${out.tasks.length} task${out.tasks.length > 1 ? 's' : ''}: ${out.tasks.map((t) => t.text).join(' · ')}`, 'ok', { source: out.source });
      }
    } catch (e) {
      s.plan = null;
      const guidance = commentId ? 'Send this pin again or review it manually.' : 'Send your request again.';
      const text = `${fallbackReason(e)}. No changes were made. ${guidance}`;
      s.plannerReply = { kind: 'error', text, source: 'system' };
      this.log('System', 'Planner error: ' + text, 'bad');
    }
    // Dispatch already supplied the lead's approval. Keep the room busy through
    // the handoff so no browser can edit or approve a transient proposal.
    if (commentId && s.plan) {
      s.plan.reviewer = s.clientName;
      s.plan.approvedBy = dispatchedBy;
      s.plan.status = 'approved';
      return this.runBuild();
    }
    this.reopenPins(null);
    const needsClient = s.plannerReply && !commentId && !s.comments.some((pin) => pin.status === 'open');
    s.waitingOn = needsClient ? 'client' : 'lead';
    s.building = false;
    this.save();
  }

  /** Stage replacements on a private ledger. Reserve stable IDs for retries and the timeline. */
  candidateChecks(p) {
    const s = this.state;
    const ledger = s.checks.map((c) => ({ ...c }));
    const ids = [];
    for (const [i, t] of p.tasks.entries()) {
      const e = t.expectation;
      const field = e.kind === 'text_in_section' ? 'row' : e.kind === 'link_target_exists' ? 'href' : 'label';
      const value = { text_in_section: 'value', section_theme: 'theme', hero_media: 'mediaId' }[e.kind] || 'label';
      const old = ledger.find((c) => !c.supersededBy && c.kind === e.kind && c.section === t.section &&
        (e.kind === 'section_theme' || e.kind === 'hero_media' || c.expect[field] === e[field]));
      if (old && old.expect[value] === e[value]) {
        ids.push(old.id);
        continue;
      }
      const id = p.checkIds?.[i] || `C${s.nextCheck++}`;
      const check = { id, from: p.forComment ? `comment ${p.forComment}` : `task ${t.id}`, label: t.label || t.text,
        kind: e.kind, section: t.section, expect: { ...e }, status: 'pending', lastRun: null };
      delete check.expect.kind;
      if (old) {
        old.supersededBy = id;
        check.supersedes = old.id;
        if (value === 'theme' || value === 'value') check.change = { from: old.expect[value], to: check.expect[value] };
      }
      ledger.push(check);
      ids.push(id);
    }
    p.checkIds = ids;
    return ledger;
  }

  async runBuild() {
    const s = this.state;
    s.building = true;
    s.waitingOn = 'agents';
    s.model = s.plan.source === OFFLINE ? OFFLINE : configuredModel();
    s.lastFailure = null;
    try {
      const parentN = s.current;
      const parentHtml = this.html(parentN);
      const ledger = this.candidateChecks(s.plan);
      const active = ledger.filter((c) => !c.supersededBy);
      for (const c of active) {
        if (c.kind !== 'hero_media' || c.expect.mediaKind === 'original') continue;
        const item = this.attachment(c.expect.mediaId);
        if (!item || (item.generated ? 'illustration' : item.kind) !== c.expect.mediaKind) throw new Error('Missing media');
      }
      const targets = active.filter((c) => s.plan.checkIds?.includes(c.id));
      const pin = s.comments.find((k) => k.id === s.plan.forComment && k.status === 'dispatched');

      this.log('Builder', `Editing ${[...new Set(targets.map((c) => '#' + c.section))].join(' and ') || 'the page'} from v${parentN}…`, 'info');
      this.save();
      const b = await build({ html: parentHtml, tasks: s.plan.tasks, checks: targets, comments: pin ? [pin] : [], budget: this.budget });
      this.log('Builder', `Rewrote ${b.touched.map((x) => '#' + x).join(', ')}`, 'ok', { source: b.source });
      this.recordFallback(b);

      let candidate = b.html;
      let r = review({ ledger, html: candidate, parentHtml });
      this.logReview(r, ledger);
      this.save();

      if (!r.passed) {
        this.log('Fixer', `Repairing ${r.failed.map((f) => f.id).join(', ')} only…`, 'info');
        this.save();
        const f = await fix({ html: candidate, parentHtml, failed: r.failed, ledger, budget: this.budget });
        candidate = f.html;
        this.log('Fixer', 'Sent a repair to Argus', 'ok', { source: f.source });
        this.recordFallback(f);
        r = review({ ledger, html: candidate, parentHtml });
        this.logReview(r, ledger);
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
      const source = s.model === OFFLINE ? OFFLINE : b.source;
      const restores = s.plan.tasks.flatMap((t) => t.restore ? [t.restore] : []);
      s.versions.push({ n, parent: parentN, by: 'Builder', source, at: new Date().toISOString(), tasks: s.plan.tasks.map((t) => t.text), checks,
        forComment: s.plan.forComment || null, ...(restores.length ? { restores } : {}) });
      s.checks = ledger;
      for (const c of s.checks) {
        const res = r.checks.find((x) => x.id === c.id);
        if (res) { c.status = res.status; c.message = res.message; c.lastRun = n; }
      }
      if (pin) { pin.status = 'resolved'; pin.resolvedIn = n; }
      s.current = n;
      s.plan.status = 'built';
      s.plan.version = n;
      s.waitingOn = s.comments.some((k) => k.status === 'open') ? 'lead' : 'client';
      this.log('System', `v${n} is ready for ${s.plan.reviewer || s.clientName} to review`, 'ok');
    } catch (e) {
      if (s.plan) s.plan.status = 'failed';
      s.waitingOn = 'lead';
      const message = fallbackReason(e) + '. The last verified version is unchanged. Retry from the lead view.';
      s.lastFailure = { at: new Date().toISOString(), checks: [{ id: 'Build', message }] };
      this.log('System', message, 'bad');
    } finally {
      if (s.plan?.status === 'failed') s.plan.at = planTime(s.plan.at);
      s.building = false;
      this.save();
    }
  }

  logReview(r, ledger) {
    for (const c of r.checks) {
      const check = ledger.find((x) => x.id === c.id);
      this.log('Argus', `${c.id} ${check?.label || ''}: ${c.message}`, c.status === 'pass' ? 'ok' : 'bad');
    }
  }

  /** Text of a row on a version, used by the UI for "Sunday · 14:00 → 16:00". */
  row(n, day) { return rowText(getSection(this.html(n), 'hours'), day); }
}
