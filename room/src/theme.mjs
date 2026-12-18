// Only a palette name crosses the agent boundary. Keep the original page intact
// and add our own CSS to the new version, including for rooms saved before themes.
const palettes = {
  green: ['#064e3b', '#022e22', '#b9f4b2'],
  blue:  ['#16476f', '#0a243f', '#bde7ff'],
  rose:  ['#802d4a', '#44162d', '#ffd3db'],
  amber: ['#85420d', '#442307', '#ffe29c'],
  plum:  ['#5b326d', '#30193f', '#efd1ff'],
};

export const HERO_THEMES = Object.freeze([...Object.keys(palettes), 'classic']);

function style([base, shade, accent]) {
  return `<style id="dispatch-hero-theme">
  #hero {
    align-items: flex-start; text-align: left; color: #fffdf6;
    background: linear-gradient(100deg, ${shade}fa, ${base}e8 45%, ${base}38 100%),
      url('/images/flora-interior.webp') center 53% / cover, ${base};
  }
  #hero h1 { font-size: clamp(46px, 8vw, 88px); line-height: 1.06; letter-spacing: -.035em; margin-bottom: 20px; }
  #hero h1::before { content: ""; display: block; width: 56px; height: 3px; margin-bottom: 28px; background: ${accent}; }
  #hero p { max-width: 32ch; line-height: 1.45; }
  #hero a, #hero button { margin: 4px 8px 4px 0; background: ${accent}; color: ${shade}; }
  #hero a:hover, #hero button:hover { background: white; }
  @media (max-width: 560px) {
    #hero { background-image: linear-gradient(30deg, ${shade}fa, ${base}ce 68%, ${base}65), url('/images/flora-interior.webp'); }
    #hero p { font-size: 18px; }
  }
</style>\n`;
}

const styles = new Map(Object.entries(palettes).map(([name, colors]) => [name, style(colors)]));
styles.set('classic', '');

export function heroTheme(html) {
  for (const [name, block] of styles) {
    if (html.includes(block + '</head>')) return name;
  }
  return null;
}

export function setHeroTheme(html, name) {
  const prior = heroTheme(html);
  if (!prior || !styles.has(name)) throw new Error('Invalid hero theme or page');
  return html.replace(styles.get(prior) + '</head>', styles.get(name) + '</head>');
}
