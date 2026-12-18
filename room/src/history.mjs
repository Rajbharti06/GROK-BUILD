// History is evidence from the saved pages. Task descriptions and comments
// cannot supply a value to restore.
import { safeMarkup } from './checks.mjs';
import { getSection, normalizeHours, rowText, textOf } from './html.mjs';
import { redact } from './redact.mjs';
import { heroMedia, mediaValue } from './media.mjs';
import { heroTheme } from './theme.mjs';
import { findInstructions } from './untrusted.mjs';

const links = { booking: 'Booking link', menu: 'Menu link', hours: 'Hours link' };
const modes = ['undo', 'redo', 'restore'];

function snapshot(html) {
  if (typeof html !== 'string' || safeMarkup(html)) return null;
  const hero = getSection(html, 'hero');
  const sunday = rowText(getSection(html, 'hours'), 'Sunday');
  const hours = /^closed$/i.test(sunday) ? 'Closed' : normalizeHours(sunday);
  const theme = heroTheme(html);
  if (!hours || !theme) return null;
  const values = { 'Hero theme': theme, 'Hero media': mediaValue(heroMedia(html)), 'Booking link': null, 'Menu link': null, 'Hours link': null, 'Sunday hours': hours };
  for (const match of hero.matchAll(/<a\s+href\s*=\s*["']#(booking|menu|hours)["']\s*>([\s\S]*?)<\/a>/gi)) {
    const field = links[match[1]];
    const label = textOf(match[2]);
    // An ambiguous or unsafe label cannot be replayed as a verified edit.
    if (values[field] !== null || !label || label.length > 120 || /[<>]/.test(label) ||
        findInstructions(label).length || redact(label) !== label) return null;
    values[field] = label;
  }
  return values;
}

function lineage(versions) {
  const built = new Map();
  let latest;
  for (const page of versions) {
    if (!Number.isSafeInteger(page?.n) || page.n < 0 || page.status === 'failed' ||
        Object.values(page.checks || {}).some((status) => status !== 'pass')) continue;
    const connected = page.n === 0 ? page.parent == null : built.has(page.parent) && page.parent < page.n;
    if (!connected) continue;
    built.set(page.n, page);
    latest = page;
  }
  const chain = [];
  for (let page = latest; page; page = built.get(page.parent)) chain.push(page);
  return chain.reverse();
}

/** Return only changed fields, in version order, from the latest intact stretch of the project. */
export function readHistory(versions, htmlForVersion) {
  if (!Array.isArray(versions)) return [];
  const history = [];
  const pages = new Map();
  for (const page of lineage(versions)) {
    let values;
    try {
      values = snapshot(htmlForVersion(page.n));
    } catch { /* Missing or unreadable versions must never block normal planning. */ }
    if (!values) {
      // Never undo across an unknown intermediate page.
      history.length = 0;
      pages.clear();
      continue;
    }
    const parent = pages.get(page.parent);
    if (parent) {
      for (const [field, after] of Object.entries(values)) {
        const before = parent[field];
        if (after === before) continue;
        const entry = { version: page.n, fromVersion: page.parent, field, before, after };
        const target = Array.isArray(page.restores) && page.restores.find((item) =>
          item?.field === field && modes.includes(item.mode) && pages.get(item.version)?.[field] === after);
        if (target) {
          entry.mode = target.mode;
          entry.sourceVersion = target.version;
        }
        history.push(entry);
      }
    }
    pages.set(page.n, values);
  }
  return history;
}

/** Replay independent undo/redo stacks. A version can change several fields,
 * but only an edit to this field starts a new branch of its history. */
export function recall(history, field, mode, version, current) {
  if (!Array.isArray(history) || !modes.includes(mode) || !Number.isSafeInteger(current)) return null;
  const visible = history.filter((entry) => entry.version <= current);
  const changes = visible.filter((entry) => entry.field === field);
  if (!changes.length) return null;

  if (mode === 'restore') {
    if (!Number.isSafeInteger(version) || version < visible[0].fromVersion || version >= current ||
        visible.some((e) => e.fromVersion < version && version < e.version)) return null;
    const last = changes.findLast((e) => e.version <= version);
    // null is the real value of an absent link, not a missing history entry.
    const value = last ? last.after : changes[0].before;
    return value === changes.at(-1).after ? null : { version, value };
  }

  const undo = [], redo = [];
  for (const change of changes) {
    const prior = { version: change.fromVersion, value: change.before };
    if (change.mode === 'undo' && undo.at(-1)?.value === change.after) {
      undo.pop();
      redo.push(prior);
    } else if (change.mode === 'redo' && redo.at(-1)?.value === change.after) {
      redo.pop();
      undo.push(prior);
    } else {
      undo.push(prior);
      redo.length = 0;
    }
  }
  return (mode === 'undo' ? undo : redo).at(-1) ?? null;
}
