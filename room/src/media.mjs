// The only extension to the page shell is generated here. URLs always point
// to this room. Neither the file name nor model output is used as markup.
import { getSection, setSection } from './html.mjs';

export const ORIGINAL = Object.freeze({ mediaKind: 'original', mediaId: 'original' });
const idPattern = /^[0-9a-f]{32}$/;
const kinds = ['image', 'video', 'illustration'];
export const mediaName = (kind) => ({ video: 'Video', image: 'Photo', illustration: 'Grok illustration', original: 'Original image' })[kind];

export function validMedia(e) {
  return e?.mediaKind === 'original' ? e.mediaId === 'original' :
    kinds.includes(e?.mediaKind) && typeof e.mediaId === 'string' && idPattern.test(e.mediaId);
}

function parts(e) {
  if (!validMedia(e)) throw new Error('Invalid hero media');
  if (e.mediaKind === 'original') return { style: '', video: '' };
  const path = '/room/cafe/uploads/' + e.mediaId;
  const isVideo = e.mediaKind === 'video';
  const video = isVideo ? `<video src="${path}" muted playsinline loop controls preload="metadata" aria-label="Café banner video"></video>` : '';
  const rules = isVideo ? `
  main #hero { position: relative; isolation: isolate; overflow: hidden; background-image: none; padding-bottom: 90px; }
  #hero > video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: -2; }
  #hero::before { content: ""; position: absolute; inset: 0 0 44px; background: linear-gradient(0deg, transparent, #12130886 20%, #12130890 80%, #12130850); z-index: -1; pointer-events: none; }
  #hero > h1, #hero > p { pointer-events: none; }` : `
  main #hero { background-image: linear-gradient(100deg, #12130891, #100d0882 55%, #100d0852), url('${path}');
    background-position: center; background-size: cover; }`;
  return { style: `\n<style id="dispatch-media-${e.mediaKind}-${e.mediaId}">${rules}\n</style>`, video };
}

export function heroMedia(html) {
  const match = html.match(/<\/title>\n<style id="dispatch-media-(image|illustration|video)-([0-9a-f]{32})">/);
  if (!match) return html.includes('<style id="dispatch-media-') ? null : ORIGINAL;
  const media = { mediaId: match[2], mediaKind: match[1] };
  const { style, video } = parts(media);
  if (!html.includes('</title>' + style) || !getSection(html, 'hero')?.startsWith(video)) return null;
  return media;
}

export function setHeroMedia(html, media) {
  const current = heroMedia(html);
  if (!current || !html.includes('</title>')) throw new Error('Invalid media markup');
  const before = parts(current), after = parts(media);
  const fragment = getSection(html, 'hero').slice(before.video.length);
  const page = html.replace('</title>' + before.style, '</title>' + after.style);
  return setSection(page, 'hero', after.video + fragment);
}

// Never pass an uploaded URL or a trusted video tag to a content agent.
export function stripMedia(html) {
  return html.includes('<style id="dispatch-media-') ? setHeroMedia(html, ORIGINAL) : html;
}

export function mediaExpectation(attachment) {
  const mediaKind = attachment.generated ? 'illustration' : attachment.kind;
  return { kind: 'hero_media', mediaKind, mediaId: attachment.id, label: mediaName(mediaKind) };
}

export function mediaValue(e) {
  return e.mediaKind === 'original' ? 'original' : e.mediaKind + ':' + e.mediaId;
}

export function mediaFromValue(value) {
  if (typeof value !== 'string' || (value !== 'original' && !/^(image|video|illustration):[0-9a-f]{32}$/.test(value))) return null;
  const [mediaKind, mediaId] = value.split(':');
  const item = value === 'original' ? ORIGINAL : { mediaKind, mediaId };
  return validMedia(item) ? { kind: 'hero_media', ...item, label: mediaName(item.mediaKind) } : null;
}
