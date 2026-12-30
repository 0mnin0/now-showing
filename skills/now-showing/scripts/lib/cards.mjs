// Title cards. They are drawn by the filmed page itself, on top of everything, so they carry the
// site's own typeface and colours. They are counted as cards, never as pictures of the website.
import { NsError, EXIT } from './errors.mjs';
import { siteOf } from './net.mjs';

const plainText = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export async function pageText(stage) {
  return stage.inMain(() => {
    const parts = [document.title];
    for (const meta of document.querySelectorAll('meta[name="description"],meta[property="og:title"],meta[property="og:description"],meta[property="og:site_name"]')) parts.push(meta.content);
    for (const element of [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,a,button')].slice(0, 2000)) parts.push(element.textContent.trim());
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT, (node) =>
      (node.parentElement?.closest('script,style,noscript,template') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    while (walker.nextNode()) { const line = walker.currentNode.data.trim(); if (line) parts.push(line); }
    return parts;
  });
}

export function isOnPage(card, lines, url) {
  const page = ` ${plainText(lines.join(' '))} `;
  // Pages that animate their headings cut them into single words or letters, so spaces do not count
  // when several words are compared, or when a word is all that an element says.
  const tight = (s) => plainText(s).replaceAll(' ', '');
  let pageTight = '';
  const edges = new Set([0]);          // where a word begins or ends; a match must not start or stop inside one
  for (const word of lines.flatMap((line) => plainText(line).split(' '))) { pageTight += word; edges.add(pageTight.length); }
  const spelled = (letters) => {
    for (let at = pageTight.indexOf(letters); at >= 0; at = pageTight.indexOf(letters, at + 1)) if (edges.has(at) && edges.has(at + letters.length)) return true;
    return false;
  };
  const whole = new Set(lines.map(tight));
  const has = (text) => {
    if (!text) return true;
    const words = plainText(text);
    if (words === plainText(siteOf(url)) || words === plainText(new URL(url).hostname)) return true;
    return page.includes(` ${words} `) || whole.has(tight(text)) || (words.split(' ').length > 1 && spelled(tight(text)));
  };
  return has(card.text) && has(card.small);
}

export async function checkCardTexts(cards, stage, extraLines = []) {
  const lines = [...await pageText(stage), ...extraLines];
  const invented = cards.filter((card) => card.source === 'page' && !isOnPage(card, lines, stage.url));
  if (invented.length) {
    throw new NsError(`${invented.map((card) => `Card "${card.id}" ("${[card.text, card.small].filter(Boolean).join(' / ')}")`).join(', ')} says "source": "page", but this text is not on the page.`, {
      next: 'Use words that are on the page, or set "source": "user" if the user gave you this text.', exit: EXIT.usage,
    });
  }
}

export async function setCard(stage, card, style = {}) {
  const look = await stage.inMain(raiseCard, { text: card.text, small: card.small ?? '', style });
  await stage.quiet();
  return look;
}

export async function showCard(stage, opacity) {
  await stage.inMain(async (value) => { window.__nsCard.show(value); await window.__ns.paint(); }, opacity);
}

export const cardOpacity = (k, frames, fps) => {
  const fade = Math.min(Math.round(fps * 0.2), Math.floor(frames / 3));
  return Math.min(1, (k + 1) / (fade + 1), (frames - k) / (fade + 1));
};

// Runs in the page.
async function raiseCard({ text, small, style }) {
  const parse = (value) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    pen.clearRect(0, 0, 1, 1); pen.fillStyle = value; pen.fillRect(0, 0, 1, 1);
    return [...pen.getImageData(0, 0, 1, 1).data];
  };
  const luminance = ([r, g, b]) => [r, g, b].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const css = (c) => `rgb(${c.slice(0, 3).join(',')})`;

  // The heading speaks for the site: its typeface, weight, colour, and what lies behind it.
  const headings = [...document.querySelectorAll('h1,h2')].filter((h) => h.textContent.trim());
  const sample = headings.find((h) => h.tagName === 'H1') || headings[0] || document.body;
  const look = getComputedStyle(sample);
  let background = null;
  for (let node = sample; node && !background; node = node.parentElement) {
    const colour = parse(getComputedStyle(node).backgroundColor);
    if (colour[3] === 255) background = colour;
  }
  background = background || [255, 255, 255, 255];
  let colour = parse(look.color);
  if (colour[3] < 255) colour = parse(getComputedStyle(document.body).color);
  if (style.background) background = parse(style.background);
  if (style.color) colour = parse(style.color);
  let adjusted = null;
  if (contrast(colour, background) < 4.5) {
    const dark = luminance(background) < 0.4;
    if (!style.background) background = dark ? [0, 0, 0] : [255, 255, 255];
    colour = contrast([0, 0, 0], background) > contrast([255, 255, 255], background) ? [0, 0, 0] : [255, 255, 255];
    adjusted = css(colour);
  }
  const family = style.font || look.fontFamily;
  const weight = style.weight || look.fontWeight;
  const spacing = (parseFloat(look.letterSpacing) || 0) / parseFloat(look.fontSize);
  const upper = style.uppercase ?? look.textTransform === 'uppercase';
  await document.fonts.load(`${weight} 40px ${family}`, text + small).catch(() => {});

  document.querySelector('ns-card')?.remove();
  const host = document.createElement('ns-card');
  host.setAttribute('popover', 'manual');
  const root = host.attachShadow({ mode: 'open' });
  const set = (element, rules) => { for (const [key, value] of Object.entries(rules)) element.style.setProperty(key, value, 'important'); };
  set(host, {
    position: 'fixed', inset: '0', width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none', margin: '0', padding: '0', border: '0',
    display: 'grid', 'place-items': 'center', overflow: 'hidden', background: css(background), color: css(colour), opacity: '1', transform: 'none', filter: 'none', cursor: 'none', 'z-index': '2147483647',
  });
  const block = document.createElement('div');
  set(block, { 'max-width': '84vw', 'text-align': 'center', 'text-wrap': 'balance', 'font-family': family, 'font-weight': weight, 'letter-spacing': `${spacing}em`, 'line-height': '1.12', 'text-transform': upper ? 'uppercase' : 'none', hyphens: 'none' });
  const line = document.createElement('div'); line.textContent = text;
  const second = document.createElement('div'); second.textContent = small;
  set(second, { 'font-size': '0.42em', 'margin-top': '0.9em', 'text-transform': 'none', 'letter-spacing': '0' });
  block.append(line); if (small) block.append(second);
  root.append(block);
  document.documentElement.append(host);
  host.showPopover();
  for (let size = Math.min(innerWidth, innerHeight) * 0.13; size > 8; size *= 0.94) {
    set(block, { 'font-size': `${size}px` });
    const lines = Math.round(line.getBoundingClientRect().height / (size * 1.12));
    if (block.scrollWidth <= Math.ceil(block.clientWidth) && block.offsetWidth <= innerWidth * 0.84 + 1 && lines <= (innerWidth > innerHeight ? 2 : 3)) break;
  }
  window.__nsCard = { show(opacity) { set(block, { opacity: String(opacity) }); } };
  return { background: css(background), color: css(colour), family, adjusted };
}
