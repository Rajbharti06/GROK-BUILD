// Grok draws the scene using a tiny, numeric vector vocabulary. Reconstruct SVG
// from validated values only. Neither arbitrary markup nor a URL can be emitted.
import { AgentError, askJSON } from './llm.mjs';
import { wrapUntrusted } from './untrusted.mjs';

const ART_DIRECTION = `Draw a bespoke 1200 by 700 editorial vector illustration as a website banner for Café Flora. Depict what the client describes, as an illustration even if they ask for a photo. It is a concept, not a likeness of a real place.
Return only JSON {"background":"#rrggbb","shapes":[...]}.
Draw from back to front using 30 to 60 compact shape arrays. Coordinates in pixels. Hex colors only, no alpha. Use only these primitives:
["rect","#rrggbb",x,y,width,height]
["ellipse","#rrggbb",centerX,centerY,radiusX,radiusY]
["polygon","#rrggbb",x1,y1,x2,y2,x3,y3,...]
["path","#rrggbb","M ... Q ... L ... Z"] (a filled SVG path).
Use an intentional graphic composition with strong silhouettes, a restrained palette, luminous windows, foreground details, convincing light and shadow, and architectural detail. Fill the canvas edge to edge. Place the focal point slightly right of center. For an exterior request, show the storefront outside, an awning, café windows, a sidewalk with outdoor tables, and potted trees or plants. Do not draw any text, lettering, logos, buttons, people, or overlays. Do not return code or markup.`;

const invalid = () => new AgentError('Grok returned an invalid illustration');
function paint(value) {
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) throw invalid();
  return value;
}

function shape(row) {
  if (!Array.isArray(row)) throw invalid();
  const [type, color, ...args] = row;
  const fill = paint(color);
  if (type === 'path') {
    const [d] = args;
    if (args.length !== 1 || typeof d !== 'string' || d.length > 1000 ||
        !/^[Mm][MmZzLlHhVvCcSsQqTtAa0-9., +\-]+$/.test(d)) throw invalid();
    return `<path fill="${fill}" d="${d}"/>`;
  }
  if (args.length > 120 || args.some((n) => !Number.isFinite(n) || Math.abs(n) > 5000)) throw invalid();
  if (type === 'polygon' && args.length >= 6 && args.length % 2 === 0) {
    return `<polygon fill="${fill}" points="${args.join(' ')}"/>`;
  }
  const [x, y, w, h] = args;
  if (args.length !== 4 || w <= 0 || h <= 0) throw invalid();
  if (type === 'rect') return `<rect fill="${fill}" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  if (type === 'ellipse') return `<ellipse fill="${fill}" cx="${x}" cy="${y}" rx="${w}" ry="${h}"/>`;
  throw invalid();
}

export function drawIllustration(scene) {
  if (!Array.isArray(scene?.shapes) || scene.shapes.length < 6 || scene.shapes.length > 150) throw invalid();
  return '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="700" viewBox="0 0 1200 700">' +
    '<rect width="1200" height="700" fill="' + paint(scene.background) + '"/>' +
    scene.shapes.map(shape).join('') + '</svg>';
}

export async function illustrate(text, budget) {
  const scene = await askJSON(ART_DIRECTION, wrapUntrusted('creative brief', text),
    { budget, what: 'Illustrator', maxTokens: 5500 });
  return drawIllustration(scene);
}
