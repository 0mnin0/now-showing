// The stage: one page in a fresh browser context, with the clock stopped before the first script.
// scout, shoot, preview and the title cards all use it, so they all see the same page.
import { readFileSync } from 'node:fs';
import { NsError, EXIT } from './errors.mjs';
import { createGate, parseAddress, sameSite } from './net.mjs';
import { animatedKind } from './images.mjs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const CLOCK = read('./clock.js');
const GUARD = read('./guard.js');

const real = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const withTimeout = (promise, ms, fallback) => {
  let timer;
  return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })])
    .finally(() => clearTimeout(timer));
};
// Requests that never end on purpose must not hold up the shoot.
const ENDLESS = new Set(['websocket', 'eventsource', 'media', 'ping', 'beacon']);

export async function openStage(browser, options) {
  const stage = new Stage(browser, options);
  try { await stage.open(); } catch (error) { await stage.close(); throw error; }
  return stage;
}

export class Stage {
  constructor(browser, {
    url, width, height, scale = 1, fps = 30, local = false, gate, hide = [], date = Date.now(), seed = 1,
    locale = 'en-US', loadTimeout = 60000, frozen = true, onDocument,
  }) {
    this.browser = browser;
    this.url = parseAddress(url).href;
    this.gate = gate || createGate({ local });
    this.size = { width, height, scale };
    this.fps = fps;
    this.frameMs = 1000 / fps;
    this.settings = { hide, date, seed, locale, loadTimeout, frozen };
    this.onDocument = onDocument;
    this.elapsed = 0;                  // virtual milliseconds since the page opened
    this.pending = new Map();
    this.refused = [];                 // navigations that were stopped
    this.animated = new Map();         // picture address -> kind
    this.sniffing = new Set();
    this.lastRequest = 0;
    this.notes = { clicks: [] };
  }

  async open() {
    await this.gate.assert(this.url);
    const { hide, date, seed, locale, loadTimeout, frozen } = this.settings;
    this.context = await this.browser.newContext({
      viewport: { width: this.size.width, height: this.size.height },
      deviceScaleFactor: this.size.scale,
      bypassCSP: true, serviceWorkers: 'block', acceptDownloads: false, permissions: [],
      reducedMotion: 'no-preference', colorScheme: 'light', locale,
    });
    const boot = { frozen, date, seed };
    const css = [
      '*,*::before,*::after{scroll-behavior:auto!important;caret-color:transparent!important}',
      'html,body{scroll-snap-type:none!important}',
      ...hide.map((selector) => `${selector}{${HIDDEN}}`),
    ];
    await this.context.addInitScript({
      content: `window.__nsBoot=${JSON.stringify(boot)};\n${CLOCK}\n${GUARD}\n(${dress})(${JSON.stringify(css)});`,
    });
    this.page = await this.context.newPage();
    this.context.on('page', (page) => { if (page !== this.page) page.close().catch(() => {}); });
    this.page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
    this.page.on('crash', () => { this.crashed = true; });
    this.watchNetwork();
    this.cdp = await this.context.newCDPSession(this.page);
    await this.watchRequests();
    // Until the clock takes hold of a new animation, some real time passes, on a slow computer more
    // than a short animation lasts. At speed 0 the browser itself does not move it at all.
    if (frozen) {
      await this.cdp.send('Animation.enable');
      await this.cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
    }
    await this.load(loadTimeout);
  }

  watchNetwork() {
    this.page.on('request', (request) => {
      this.lastRequest = Date.now();
      if (!ENDLESS.has(request.resourceType())) this.pending.set(request, Date.now());
    });
    this.page.on('requestfailed', (request) => this.pending.delete(request));
    this.page.on('requestfinished', (request) => {
      this.pending.delete(request);
      if (request.resourceType() !== 'image') return;
      const job = (async () => {
        const response = await request.response();
        const type = response?.headers()['content-type'] || '';
        if (!/gif|webp|png|avif|octet-stream/.test(type) && !/\.(gif|webp|a?png|avif)(\?|$)/i.test(request.url())) return;
        const kind = animatedKind(await response.body());
        if (kind) this.animated.set(request.url(), kind);
      })().catch(() => {}).finally(() => this.sniffing.delete(job));
      this.sniffing.add(job);
    });
  }

  // Looks at every request before it leaves, redirects included.
  async watchRequests() {
    await this.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    const { frameTree } = await this.cdp.send('Page.getFrameTree');
    const mainFrame = frameTree.frame.id;
    this.cdp.on('Fetch.requestPaused', async (event) => {
      const { requestId, request, resourceType, frameId } = event;
      let reason = null;
      try {
        const target = new URL(request.url);
        const web = target.protocol === 'http:' || target.protocol === 'https:';
        if (web && !(await this.gate.allows(request.url))) reason = 'private address';
        else if (resourceType === 'Document') {
          if (request.method !== 'GET') reason = 'form submission';
          else if (frameId === mainFrame && !sameSite(request.url, this.url)) reason = 'another site';
        }
      } catch { reason = 'unreadable address'; }
      if (reason && resourceType === 'Document') this.refused.push({ url: request.url, reason, main: frameId === mainFrame });
      if (!reason && resourceType === 'Document') this.onDocument?.(request.url);
      const answer = reason
        ? this.cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
        : this.cdp.send('Fetch.continueRequest', { requestId });
      await answer.catch(() => {});       // the page may be gone already
    });
  }

  async load(timeout) {
    let response;
    try {
      response = await this.page.goto(this.url, { waitUntil: 'commit', timeout });
    } catch (error) {
      const refusal = this.refused.find((entry) => entry.main);
      if (refusal?.reason === 'private address') {
        throw new NsError(`${this.url} leads to ${refusal.url}, which is in a private network.`, {
          next: 'If that is what you want to film, add --local.', exit: EXIT.refused,
        });
      }
      if (refusal) {
        throw new NsError(`${this.url} leads to another site: ${refusal.url}`, {
          next: 'If that site is yours or you may film it, use its address directly.', exit: EXIT.refused,
        });
      }
      const known = /net::(\w+)/.exec(error.message)?.[1];
      const code = (await this.gate.look?.(new URL(this.url).hostname))?.verdict === 'unknown' ? 'this name was not found'
        : /TUNNEL|HTTP_RESPONSE_CODE/.test(known) ? 'no connection to the server' : known || (/Timeout/.test(error.message) ? 'no answer in time' : 'unknown reason');
      throw new NsError(`${this.url} could not be opened (${code}).`, {
        next: 'Check the address in a normal browser and your internet connection, then run the command again.', exit: EXIT.unreachable,
      });
    }
    const status = response?.status() ?? 0;
    if (status >= 400) {
      throw new NsError(`${this.url} answered with status ${status}.`, {
        next: status === 401 || status === 403
          ? 'The page does not let this browser in. Pages behind a login or a bot check are not supported.'
          : 'Open the address in a normal browser and correct it.',
        exit: EXIT.unreachable,
      });
    }
    // The stopped clock can hold back scripts that wait for a timer, so "load" is awaited but not required.
    await this.page.waitForLoadState('load', { timeout: Math.min(timeout, 30000) }).catch(() => {});
    await this.quiet(10000);
    await this.badSelectors();
  }

  async badSelectors() {
    for (const selector of this.settings.hide) {
      const fine = await this.page.evaluate((s) => { try { document.querySelector(s); return true; } catch { return false; } }, selector);
      if (!fine) throw new NsError(`"${selector}" in "hide" is not a valid CSS selector.`, { next: 'Correct it, in trailer.json or after --hide.', exit: EXIT.usage });
    }
  }

  // Waits, in real time, until the network has nothing left to deliver. The page's clock stands still.
  async quiet(limit = 5000) {
    const start = Date.now();
    let waited = false;
    while (Date.now() - start < limit) {
      const now = Date.now();
      for (const [request, since] of this.pending) if (now - since > 15000) this.pending.delete(request);
      if (!this.pending.size) break;
      waited = true;
      await real(15);
    }
    return waited;
  }

  async inFrames(fn, argument) {
    const [main, ...children] = this.page.frames();
    const result = await this.inMain(fn, argument);
    await Promise.all(children.map((frame) => withTimeout(frame.evaluate(fn, argument).catch(() => null), 10000, null)));
    return result;
  }

  // The page may be changing to another page of the same site after a click; then try once more there.
  async inMain(fn, argument) {
    try { return await this.page.mainFrame().evaluate(fn, argument); } catch (error) {
      if (this.crashed) throw new NsError('The page crashed while it was being filmed.', { next: 'Run the same command again, it continues where it stopped. If it crashes again, use --jobs 1.' });
      if (!/context was destroyed|navigation|detached/i.test(error.message)) throw error;
      await this.page.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
      await this.quiet();
      return this.page.mainFrame().evaluate(fn, argument);
    }
  }

  // One step of the clock everywhere, then drawing. Nothing the network owes the page is skipped.
  // `camera` scrolls or moves the mouse at the right moment inside the step.
  async step(ms = this.frameMs, { draw = true, camera } = {}) {
    const before = this.lastRequest;
    await this.inFrames((time) => window.__ns.advance(time), ms);
    if (camera) await camera();
    await this.inFrames(() => window.__ns.frame());
    this.elapsed += ms;
    if (draw) await this.draw(before);
  }

  async draw(before = this.lastRequest) {
    await this.inMain(() => window.__ns.paint());
    const children = this.page.frames().slice(1);
    await Promise.all(children.map((frame) => withTimeout(frame.evaluate(() => window.__ns.hold()).catch(() => null), 10000, null)));
    if (this.pending.size || this.lastRequest !== before) {
      await this.quiet();
      await this.inMain(async () => {
        const seen = [...document.images].filter((image) => {
          const box = image.getBoundingClientRect();
          return box.bottom > 0 && box.top < innerHeight && box.width > 0 && image.complete && image.naturalWidth;
        });
        await Promise.all(seen.map((image) => image.decode().catch(() => {})));
        await window.__ns.paint();
      });
    }
  }

  // Lets virtual time pass without taking pictures.
  async run(ms, options) {
    const steps = Math.max(0, Math.round(ms / this.frameMs));
    for (let i = 0; i < steps; i++) await this.step(this.frameMs, options);
  }

  async ready({ wait = 1500, expression = null, timeout = 30000 } = {}) {
    await this.inMain(() => document.fonts?.ready.then(() => true));
    await this.run(wait);
    if (!expression) return;
    for (let passed = 0; passed < timeout; passed += this.frameMs) {
      const done = await this.page.evaluate((code) => Boolean((0, eval)(code)), expression).catch((error) => {
        throw new NsError(`The "ready" expression failed: ${error.message.split('\n')[0]}`, { next: 'Correct "ready.expression" in trailer.json.', exit: EXIT.usage });
      });
      if (done) return;
      await this.step();
    }
    throw new NsError(`The page was not ready after ${timeout / 1000} seconds of page time.`, {
      next: `Check "ready.expression" in trailer.json (${expression}) or raise "ready.timeout".`,
    });
  }

  // Links to other sites that a click hit are stopped inside the page; they belong in the warnings too.
  async collectStopped() {
    const links = await this.inMain(() => window.__nsStopped.splice(0)).catch(() => []);
    for (const url of new Set(links)) this.refused.push({ url, reason: 'another site or window', main: true });
  }

  // What scrolls: the page itself, a box inside it, or nothing (then the page listens to the wheel or stands still).
  async scroller() {
    return this.inMain(() => {
      const page = document.scrollingElement || document.documentElement;
      const style = getComputedStyle(document.documentElement);
      const locked = (value) => value === 'hidden' || value === 'clip';
      const bodyStyle = document.body ? getComputedStyle(document.body) : style;
      if (page.scrollHeight - innerHeight > 40 && !locked(style.overflowY) && !(style.overflowY === 'visible' && locked(bodyStyle.overflowY))) {
        return { type: 'page', length: page.scrollHeight - innerHeight };
      }
      let best = null;
      for (const element of document.querySelectorAll('body *')) {
        if (element.scrollHeight - element.clientHeight < 40) continue;
        const { overflowY } = getComputedStyle(element);
        if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
        const box = element.getBoundingClientRect();
        if (box.width * box.height < innerWidth * innerHeight * 0.6) continue;
        const middle = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        if (!middle || !element.contains(middle)) continue;       // an invisible or closed panel
        if (!best || element.scrollHeight > best.scrollHeight) best = element;
      }
      if (!best) return { type: 'none', length: 0 };
      best.setAttribute('data-ns-scroller', '');
      return { type: 'box', length: best.scrollHeight - best.clientHeight };
    });
  }

  async scrollTo(y) {
    return this.inMain((top) => {
      const box = document.querySelector('[data-ns-scroller]');
      if (box) box.scrollTop = top; else window.scrollTo(window.scrollX, top);
      return box ? box.scrollTop : window.scrollY;
    }, y);
  }

  async scrollPosition() {
    return this.inMain(() => { const box = document.querySelector('[data-ns-scroller]'); return box ? box.scrollTop : window.scrollY; });
  }

  // One notch of a mouse wheel, sent as real input, at the middle of the window unless told otherwise.
  async wheel(delta = 120, x = this.size.width / 2, y = this.size.height / 2) {
    await this.page.mouse.move(x, y);
    await this.page.mouse.wheel(0, delta);
  }

  async box(selector) {
    const box = await this.inMain((s) => {
      let element;
      try { element = document.querySelector(s); } catch { return { invalid: true }; }
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }, selector);
    if (box?.invalid) throw new NsError(`"${selector}" is not a valid CSS selector.`, { next: 'Correct it in trailer.json.', exit: EXIT.usage });
    if (!box || !box.width || !box.height) {
      throw new NsError(`Nothing on the page matches "${selector}", or it is not visible at that moment.`, {
        next: 'Look at "headings" in scout.json for selectors, or use a scroll position instead.', exit: EXIT.usage,
      });
    }
    return box;
  }

  // `clip` is a part of the window in CSS pixels. Chrome draws it anew at the size asked for, so
  // text and shapes stay sharp when a part is shown larger.
  async shot({ clip, pixels = this.size.scale, quality = 95, type = 'jpeg' } = {}) {
    const { x, y, width, height } = clip ?? { x: 0, y: 0, width: this.size.width, height: this.size.height };
    const scrolled = await this.inMain(() => ({ x: window.scrollX, y: window.scrollY }));
    const options = {
      format: type, fromSurface: true, captureBeyondViewport: false,
      clip: { x: x + scrolled.x, y: y + scrolled.y, width, height, scale: (this.size.width * pixels) / width },
    };
    if (type === 'jpeg') options.quality = quality;
    const { data } = await withTimeout(this.cdp.send('Page.captureScreenshot', options), 180000, {});
    if (!data) throw new NsError('Chrome did not return a picture.', { next: 'Run the same command again, it continues where it stopped.' });
    return Buffer.from(data, 'base64');
  }

  // What is on screen right now that the clock does not control.
  async uncontrolled() {
    await Promise.all(this.sniffing);
    const animated = Object.fromEntries(this.animated);
    const found = await this.inMain((known) => {
      const inView = (element) => {
        const box = element.getBoundingClientRect();
        return box.width > 1 && box.height > 1 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
      };
      const kinds = [];
      for (const image of document.images) {
        const kind = known[image.currentSrc] || (/^data:image\/gif/.test(image.currentSrc) ? 'GIF' : null);
        if (kind && inView(image)) kinds.push(kind);
      }
      if (Object.keys(known).length) {
        for (const element of document.querySelectorAll('body, body *')) {
          const background = getComputedStyle(element).backgroundImage;
          if (background === 'none') continue;
          for (const [address, kind] of Object.entries(known)) if (background.includes(`"${address}"`) && inView(element)) kinds.push(kind);
        }
      }
      return { kinds, notes: { ...window.__ns.notes } };
    }, animated);
    const warnings = [];
    for (const kind of new Set(found.kinds)) warnings.push(`animated ${kind} in view: it runs in real time and will not move evenly`);
    if (found.notes.offscreenCanvas) warnings.push('a canvas is drawn by a web worker (OffscreenCanvas): the clock does not reach it');
    else if (found.notes.workers) warnings.push('the page uses web workers: anything they time themselves runs in real time');
    if (found.notes.liveStreams) warnings.push('live video stream: it cannot be stepped frame by frame');
    if (found.notes.lateVideoSeeks) warnings.push('a video answered too slowly at least once: single frames may repeat');
    return warnings;
  }

  // Hides more elements while the page is open (scout finds banners only after looking).
  async hide(selectors) {
    await this.inMain(({ list, rules }) => {
      const sheet = new CSSStyleSheet();
      for (const selector of list) sheet.insertRule(`${selector}{${rules}}`, sheet.cssRules.length);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }, { list: selectors, rules: HIDDEN });
  }

  async close() { await this.context?.close().catch(() => {}); }
}

export const HIDDEN = 'opacity:0!important;visibility:hidden!important;pointer-events:none!important;transition:none!important;animation:none!important';

// Runs in the page: a style sheet that is there before the first paint and stays there.
function dress(rules) {
  const sheet = new CSSStyleSheet();
  for (const rule of rules) { try { sheet.insertRule(rule, sheet.cssRules.length); } catch { /* reported by badSelectors() */ } }
  const wear = () => { if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; };
  wear();
  document.addEventListener('DOMContentLoaded', wear);
  window.addEventListener('load', wear);
}
