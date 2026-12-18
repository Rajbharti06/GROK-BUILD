// The model can refer to a field. Only a value retrieved from verified versions
// can become a restore. Neither the old prompt nor a model-supplied value is replayed.
import { recall } from './history.mjs';
import { findInstructions, wrapUntrusted } from './untrusted.mjs';

const fields = [
  ['Hero media', /\b(photo|image|video|clip|illustration|media|picture)\b/i],
  ['Hero theme', /\b(bg|background|theme|colou?rs?|palette|look|style)\b/i],
  ['Menu link', /\bmenu (button|link)\b/i],
  ['Hours link', /\bhours (button|link)\b/i],
  ['Booking link', /\b(booking|reserv(?:e|ation)|cta)\b/i],
  ['Sunday hours', /\b(sundays?|opening hours|closing time)\b/i],
];

function target(text) {
  const matches = fields.filter(([, pattern]) => pattern.test(text)).map(([field]) => field);
  if (matches.includes('Hero media') && matches.includes('Hero theme') && !/\b(theme|colou?r)\b/i.test(text)) {
    matches.splice(matches.indexOf('Hero theme'), 1);
  }
  if (!matches.length && /\b(button|link)\b/i.test(text)) matches.push('Booking link');
  if (!matches.length && /\bhours\b/i.test(text)) matches.push('Sunday hours');
  return matches;
}

const historyWords = /\b(undo|redo|reapply|restore|revert|reverse|previous|prior|original|old|as it was|used to be|last (?:version|bg|background|theme|colou?r)|earlier (?:version|bg|background|theme)|(?:like|as) (?:it was )?before|(?:put|bring|go|switch|change|set|want|give|it|theme|background|bg|button|hours) back|v(?:ersion)?\s*\d+)\b/i;

// Resolve a short reply ("the background") using only this pin or this
// unanswered client request. New requests never inherit an unrelated pin.
export function historyRequest(message, memory, section) {
  if (!memory || findInstructions(message).length) return null;
  let text = message.trim();
  const previous = memory.turns?.at(-1)?.request;
  if (!historyWords.test(text) && previous && historyWords.test(previous) &&
      /^(?:just |only |the |i meant? |its |that )*(?:bg|background|theme|colou?r|photo|picture|image|video|illustration|media|button(?: text)?|booking link|sunday(?: hours)?|hours)[.!? ]*$/i.test(text)) {
    text = previous + ' ' + text;
  }
  // A short answer can also supply the version missing from the first request.
  if (previous && !target(text).length && /^(?:from )?v(?:ersion)?\s*\d+[.!? ]*$/i.test(text) && target(previous).length === 1) {
    text = target(previous)[0] + ' ' + text;
  }
  if (!historyWords.test(text)) return null;
  if (/\b(monday|tuesday|wednesday|thursday|friday|saturday)s?\b/i.test(text)) {
    return { clarification: 'Only Sunday hours can be restored. Weekday and Saturday hours are protected.' };
  }
  // Preservation clauses constrain the change. They are not additional changes.
  text = text.replace(/(?:,?\s+(?:and |but )?(?:keep|preserve|leave)\s+(?:the |my |new |latest )*(?:button(?: text)?|opening hours|hours|booking link|background)(?: (?:unchanged|as is|alone))?[.! ]*)$/i, '');
  const explicit = [...text.matchAll(/\bv(?:ersion)?\s*(\d+)\b/gi)];
  const version = explicit.length ? Number(explicit[0][1]) : /\boriginal\b/i.test(text) ? 0 : undefined;
  const mode = version !== undefined ? 'restore' : /\b(redo|reapply)\b/i.test(text) ? 'redo' : 'undo';
  const matches = target(text);
  let field = matches[0];
  const { history, current } = memory;
  // "Background" can refer to an uploaded picture or a color treatment.
  // Choose whichever of those was changed most recently on the visible page.
  if (field === 'Hero theme' && /\b(bg|background)\b/i.test(text) && !/\b(theme|colou?r)\b/i.test(text)) {
    const changed = history.findLast((h) => h.version <= (memory.pinVersion ?? current) &&
      (h.field === 'Hero theme' || h.field === 'Hero media') && (mode !== 'redo' || h.mode === 'undo'));
    if (changed) field = changed.field;
  }
  if (!field && mode === 'redo') {
    const options = fields.filter(([f]) => recall(history, f, mode, version, current));
    if (options.length === 1) field = options[0][0];
  }
  if (matches.length > 1 || explicit.length > 1 || /\b(not|don't|don’t|never|except|instead of)\b/i.test(text) ||
      /\b(and|also|then|plus)\b/i.test(text) || (['Hero theme', 'Hero media'].includes(field) && (
        /\b(button|link|menu|table|page footer|heading|title)\b/i.test(text) ||
        (section && section !== 'hero' && !/\b(hero|banner)\b/i.test(text))))) {
    return { clarification: 'Which single change should I restore? Name the section and optionally the version.' };
  }
  if (!field) {
    const choices = [...new Set(history.map((h) => h.field))].reverse()
      .filter((name) => recall(history, name, mode, version, current)?.value != null)
      .map((name) => name.toLowerCase());
    const options = new Intl.ListFormat('en', { type: 'disjunction' }).format(choices);
    return { clarification: choices.length
      ? 'Which change should I ' + (mode === 'redo' ? 'redo' : 'restore') + '? Choose ' + options + '.'
      : 'There is no matching earlier change. What would you like to change?' };
  }
  // An old pin refers to the version the client was looking at, unless the
  // request names another version. Apply the result to the newest page only.
  const anchor = mode === 'restore' ? current : memory.pinVersion ?? current;
  const result = recall(history, field, mode, version, anchor);
  const latest = history.findLast((h) => h.field === field);
  if (result && result.value == null) {
    return { clarification: `There was no ${field.toLowerCase()} in v${result.version}. I can restore earlier button text, but removing a link needs a human.` };
  }
  if (!result || result.value === latest?.after) {
    const reason = mode === 'restore' ? 'I can’t restore a different ' + field.toLowerCase() + ' from v' + version + '.'
      : 'There is no ' + field.toLowerCase() + ' change to ' + mode + ' here.';
    return { clarification: reason + ' Please specify the value you want.' };
  }
  // A restore relative to an older pin is a new selection on the live page.
  const operation = anchor < current && latest?.version > anchor ? 'restore' : mode;
  return { field, mode: operation, version: result.version, value: result.value };
}

export function memoryPrompt(memory, request) {
  if (!memory) return [];
  const { current, pinVersion, turns, history } = memory;
  const summary = (s) => JSON.stringify(s, (_key, value) => typeof value === 'string'
    ? value.replace(/^(image|video|illustration):[a-f0-9]{32}$/, '$1') : value);
  return [
    'Current version: v' + current + (pinVersion != null ? '. Pinned version: v' + pinVersion : ''),
    wrapUntrusted('verified changes oldest to newest', summary(history.slice(-16))),
    ...(turns?.length ? [wrapUntrusted('earlier clarification turns', JSON.stringify(turns.slice(-3)))] : []),
    ...(request?.field ? [wrapUntrusted('verified restore candidate', summary(request))] : []),
  ];
}
