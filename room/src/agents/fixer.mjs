// Fixer: one targeted repair. Argus independently checks the resulting candidate.
import { agentSource, allowOfflineOrThrow, askJSON } from '../llm.mjs';
import { heroMedia, setHeroMedia, stripMedia } from '../media.mjs';
import { safeMarkup } from '../checks.mjs';
import { EDITABLE, getSection } from '../html.mjs';
import { wrapUntrusted } from '../untrusted.mjs';
import { BUILDER_RULES, applySections, renderTheme, templateBuild } from './builder.mjs';

const SYSTEM = 'You are the Fixer in Beespatch. Fix only failed checks in the specified sections. Use the parent as a reference to restore protected content. Keep passing checks intact.\n' + BUILDER_RULES;

export async function fix({ html, parentHtml, failed, ledger, budget }) {
  const parent = parentHtml || html;
  const active = ledger.filter((c) => !c.supersededBy);
  const media = active.find((c) => c.kind === 'hero_media');
  if (media && heroMedia(html) && heroMedia(parent)) {
    const remaining = failed.filter((c) => c.id !== media.id);
    if (!remaining.length) return { html: setHeroMedia(html, media.expect), source: 'media renderer' };
    const result = await fix({ html: stripMedia(html), parentHtml: stripMedia(parent), budget, failed: remaining,
      ledger: active.filter((c) => c.kind !== 'hero_media') });
    return { ...result, html: setHeroMedia(result.html, media.expect) };
  }
  const broken = active.filter((c) => failed.some((f) => f.id === c.id));
  // A missing theme also fails the shell comparison. Only ask for a markup
  // repair if a problem remains after restoring the approved palette.
  const themed = renderTheme(html, broken);
  const content = broken.filter((c) => c.kind !== 'section_theme' &&
    !(c.kind === 'safe_markup' && themed !== html && !safeMarkup(themed, renderTheme(parent, broken))));
  if (!content.length && broken.length) return { html: themed, source: 'theme renderer' };
  const allowed = EDITABLE.filter((id) => content.some((c) => {
    // The global safety and unchanged checks span more than their ledger section.
    if (c.kind === 'safe_markup') {
      const problem = failed.find((f) => f.id === c.id)?.message.match(/#(hours|hero)\b/);
      return problem ? id === problem[1] : getSection(html, id) !== getSection(parent, id);
    }
    return c.kind === 'unchanged' ? id === 'hours' : id === c.section;
  }));
  const user = [
    'Repair only these sections: ' + allowed.join(', '),
    wrapUntrusted('review failures', JSON.stringify(failed.filter((f) => content.some((c) => c.id === f.id)))),
    'Required checks:', JSON.stringify(active.filter((c) => c.kind !== 'section_theme' && (c.locked || allowed.includes(c.section)))
      .map(({ id, kind, section, expect }) => ({ id, kind, section, expect }))),
    ...allowed.flatMap((id) => [
      wrapUntrusted('parent ' + id, getSection(parent, id)),
      wrapUntrusted('current ' + id, getSection(html, id)),
    ]),
  ].join('\n');
  try {
    const out = await askJSON(SYSTEM, user, { budget, what: 'Fixer', maxTokens: 2500 });
    const candidate = applySections(themed, out.sections, allowed, broken.some((c) => c.kind === 'element_exists'));
    return { html: candidate, source: agentSource() };
  } catch (error) {
    const reason = allowOfflineOrThrow(error);
    // Rebuild from the last good page. Never carry invalid markup into a fallback.
    return { html: templateBuild(parent, active), source: 'offline template', error: reason };
  }
}
