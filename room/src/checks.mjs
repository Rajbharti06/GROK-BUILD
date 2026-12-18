// The check ledger's rules. Pure functions, no I/O, no model.
// Result shape follows The-Orchestrator's quality gate: { passed, checks: [{ id, status, message }] }.
import { heroMedia, mediaValue, setHeroMedia, stripMedia, validMedia } from './media.mjs';
import { HERO_THEMES, heroTheme, setHeroTheme } from './theme.mjs';
import { EDITABLE, getSection, normTime, rowText, setSection, textOf } from './html.mjs';

const ALLOWED_TAGS = new Set(['h1', 'h2', 'h3', 'p', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'button', 'span', 'strong', 'em', 'br', 'div']);

// Compare the protected shell as well as the extracted fragments. A premature
// </section> must never hide content from the fragment checks below.
function shell(html) {
  return EDITABLE.reduce((page, id) => setSection(page, id, ''), html);
}

export function safeMarkup(html, parentHtml) {
  const media = heroMedia(html);
  if (!media || (parentHtml && (!heroMedia(parentHtml) || mediaValue(media) !== mediaValue(heroMedia(parentHtml))))) {
    return 'Unexpected banner media';
  }
  html = stripMedia(html);
  if (parentHtml) parentHtml = stripMedia(parentHtml);
  if ((html.match(/<section\b/gi) || []).length !== (html.match(/<\/section>/gi) || []).length) {
    return 'Unexpected section boundary';
  }
  for (const id of EDITABLE) {
    const fragment = getSection(html, id);
    if (!fragment?.trim()) return '#' + id + ' is missing or empty';
    const stack = [];
    // The Builder contract only allows bare tags and quoted local link targets.
    // Reject malformed tags rather than letting the browser repair them.
    for (const piece of fragment.split('<').slice(1)) {
      const match = /^(\/?)([a-z][a-z0-9]*)([^>]*)>/i.exec(piece);
      if (!match) return 'Malformed markup in #' + id;
      const [, closing, name, raw] = match;
      const tag = name.toLowerCase();
      const attrs = raw.trim();
      if (!ALLOWED_TAGS.has(tag)) return '#' + id + ' uses a forbidden <' + tag + '> tag';
      if (closing) {
        if (attrs || stack.pop() !== tag) return 'Mismatched tags in #' + id;
      } else if (tag === 'br' && (!attrs || attrs === '/')) {
        continue;
      } else {
        if (tag === 'a') {
          if (stack.includes('a') || !/^href\s*=\s*(["'])#(?:booking|menu|hours)\1$/.test(attrs)) {
            return 'Only local booking, menu or hours links are allowed in #' + id;
          }
        } else if (attrs) return 'Unexpected attributes on <' + tag + '> in #' + id;
        stack.push(tag);
      }
    }
    if (stack.length) return 'Unclosed markup in #' + id;
  }
  if (parentHtml && shell(html) !== shell(parentHtml)) return 'Content changed outside the editable sections';
  return null;
}

export function runCheck(check, html, parentHtml) {
  const fail = (message) => ({ id: check.id, status: 'fail', message });
  const pass = (message) => ({ id: check.id, status: 'pass', message });
  const e = check.expect || {};
  switch (check.kind) {
    case 'safe_markup': {
      const why = safeMarkup(html, parentHtml);
      return why ? fail(why) : pass('No scripts, handlers or outside links');
    }
    case 'hero_media': {
      const actual = heroMedia(html);
      if (check.section !== 'hero' || !validMedia(e) || !actual || mediaValue(actual) !== mediaValue(e)) {
        return fail('The banner does not match the selected media');
      }
      return pass(e.label + ' on the banner');
    }
    case 'section_theme': {
      if (check.section !== 'hero' || !HERO_THEMES.includes(e.theme)) return fail('Unknown hero theme');
      return heroTheme(html) === e.theme ? pass(`Hero uses the ${e.theme} theme`) : fail(`Expected the ${e.theme} hero theme`);
    }
    case 'text_in_section': {
      const sec = getSection(html, check.section);
      if (sec == null) return fail(`#${check.section} is missing`);
      const row = rowText(sec, e.row);
      if (row == null) return fail(`Expected exactly one ${e.row} row in #${check.section}`);
      if (e.forbid && row.toLowerCase().includes(String(e.forbid).toLowerCase())) {
        return fail(`${e.row} still says "${row}"`);
      }
      if (normTime(row) !== normTime(e.value)) return fail(`${e.row} says "${row}", expected ${e.value}`);
      return pass(`${e.row} shows ${e.value}`);
    }
    case 'link_target_exists': {
      const sec = getSection(html, check.section) ?? '';
      const target = String(e.href || '').replace(/^#/, '');
      const links = [...sec.matchAll(/<a\b[^>]*href\s*=\s*["']#([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
      const matching = links.filter((l) => l[1] === target);
      if (matching.length > 1) return fail(`More than one link to #${target} in #${check.section}`);
      const [link] = matching;
      if (!link || (e.label && textOf(link[2]).toLowerCase() !== String(e.label).trim().toLowerCase())) return fail(`No "${e.label || 'link'}" link to #${target} in #${check.section}`);
      if (!['booking', 'menu', 'hours'].includes(target) || !getSection(html, target)) return fail(`#${target} does not exist on the page`);
      return pass(`"${textOf(link[2])}" → #${target}`);
    }
    case 'element_exists': {
      const sec = getSection(html, check.section) ?? '';
      return textOf(sec).toLowerCase().includes(String(e.label).toLowerCase())
        ? pass(`"${e.label}" is in #${check.section}`)
        : fail(`"${e.label}" is missing from #${check.section}`);
    }
    case 'unchanged': {
      if (!parentHtml) return pass('Nothing to compare yet');
      const menuNow = textOf(getSection(html, 'menu'));
      const menuBefore = textOf(getSection(parentHtml, 'menu'));
      if (menuNow !== menuBefore) return fail('The menu changed');
      for (const day of e.rows || ['Monday']) {
        const now = rowText(getSection(html, 'hours'), day);
        const before = rowText(getSection(parentHtml, 'hours'), day);
        if (now == null || before == null || normTime(now) !== normTime(before)) return fail(`${day} changed from "${before}" to "${now}"`);
      }
      return pass('Menu and weekday hours unchanged');
    }
    default:
      return fail(`Unknown check kind ${check.kind}`);
  }
}

/** Run every active (not superseded) check in the ledger. */
export function runLedger(ledger, html, parentHtml) {
  const active = ledger.filter((c) => !c.supersededBy);
  // Compare against the exact shell authorized by the ledger. An arbitrary style
  // block, an extra copy or even a different approved color still fails C0.
  const theme = active.find((c) => c.kind === 'section_theme' && c.section === 'hero')?.expect?.theme;
  let expected = parentHtml && HERO_THEMES.includes(theme) && heroTheme(parentHtml)
    ? setHeroTheme(parentHtml, theme) : parentHtml;
  const media = active.find((c) => c.kind === 'hero_media' && c.section === 'hero')?.expect;
  if (expected && validMedia(media) && heroMedia(expected)) expected = setHeroMedia(expected, media);
  const checks = active.map((c) => runCheck(c, html, c.kind === 'safe_markup' ? expected : parentHtml));
  return { passed: checks.every((c) => c.status === 'pass'), checks };
}

/** The two checks every project starts with. */
export function baseChecks() {
  return [
    { id: 'C0', from: 'system', label: 'Safe markup', kind: 'safe_markup', section: 'hero', expect: {}, locked: true },
    { id: 'U', from: 'system', label: 'Menu and weekday hours unchanged', kind: 'unchanged', section: 'menu',
      expect: { rows: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] }, locked: true },
  ];
}
