// The heart of the tool: does time on the page move evenly, and only when we say so?
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser } from '../skills/now-showing/scripts/lib/browser.mjs';
import { openStage } from '../skills/now-showing/scripts/lib/stage.mjs';
import { run, scratch, serveFixtures } from './helpers.mjs';

const FRAME = 1000 / 30;
const steps = (values) => values.slice(1).map((value, i) => value - values[i]);
const between = (values, low, high) => values.forEach((value) => assert.ok(value >= low && value <= high, `${value} is not between ${low} and ${high}: ${values.map((v) => v.toFixed(3))}`));

let browser; let server; let numbers;
before(async () => {
  server = await serveFixtures({
    routes: {
      '/numbers.webm': (request, response) => {
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
        const from = range ? Number(range[1]) : 0; const to = range?.[2] ? Number(range[2]) : numbers.length - 1;
        response.writeHead(range ? 206 : 200, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(range && { 'content-range': `bytes ${from}-${to}/${numbers.length}` }) });
        response.end(numbers.subarray(from, to + 1));
      },
    },
  });
  browser = await launchBrowser({ local: true });
});
after(async () => { await browser?.close(); await server?.close(); });
const open = (page, options = {}) => openStage(browser, { url: `${server.url}/${page}`, width: 1000, height: 400, local: true, ...options });

describe('the four cases, clock stopped on a running page', () => {
  let stage; const seen = { css: [], raf: [], transition: [], count: [] };
  before(async () => {
    stage = await open('clock.html', { frozen: false });
    await stage.page.waitForTimeout(400);
    await stage.page.evaluate(() => {
      const until = performance.now.bind(performance);
      let calls = 0; window.slow = () => { calls = (calls + 1) % 20000; void until(); return calls !== 0; };     // every callback is slow on purpose
      window.__ns.freeze();
      document.getElementById('tr').classList.add('on');
      window.__ns.hold();                        // a slow computer may need a second until the next call
    });
    const read = () => stage.page.evaluate(() => ({
      css: new DOMMatrix(getComputedStyle(document.getElementById('css')).transform).m41, raf: window.rafX,
      transition: parseFloat(getComputedStyle(document.getElementById('tr')).left), count: Number(document.getElementById('n').textContent),
    }));
    for (let i = 0; i <= 30; i++) {
      if (i) await stage.step(FRAME);
      for (const [key, value] of Object.entries(await read())) seen[key].push(value);
    }
  });
  after(() => stage?.close());
  test('a CSS animation moves 6.66 to 6.67 pixels in every frame', () => between(steps(seen.css), 6.66, 6.67));
  // The page saw its last real frame before the clock stopped, so the first step is measured from the stop.
  test('requestAnimationFrame moves the same way, although every call is slow', () => between(steps(seen.raf).slice(1), 6.66, 6.67));
  test('a CSS transition that starts after the stop moves 10 pixels per frame and ends on its target', () => {
    between(steps(seen.transition), 9.99, 10.01);
    assert.equal(seen.transition[30], 300);
  });
  test('setInterval with 100 ms counts exactly 10 in 30 frames', () => assert.equal(seen.count[30] - seen.count[0], 10));
});

test('nothing moves between two steps, however long that takes', async () => {
  const stage = await open('clock.html');
  await stage.run(500);
  const read = () => stage.page.evaluate(() => [getComputedStyle(document.getElementById('css')).transform, window.rafX, document.getElementById('n').textContent, Date.now(), performance.now(), new Date().getTime()]);
  const first = await read();
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  await stage.draw();
  assert.deepEqual(await read(), first);
  await stage.close();
});

test('iframes, shadow roots, SVG and Web Animations follow the same clock', async (t) => {
  numbers = await film(t);
  const stage = await open('parts.html');
  const frame = () => stage.page.frames()[1];
  const list = { frame: [], shadow: [], svg: [], motion: [] };
  for (let i = 0; i < 45; i++) {
    await stage.step();
    list.frame.push(await frame().evaluate(() => new DOMMatrix(getComputedStyle(document.getElementById('css')).transform).m41));
    const here = await stage.page.evaluate(() => [window.shadowX(), document.getElementById('rect').x.animVal.value, parseFloat(getComputedStyle(window.waapi).marginLeft)]);
    list.shadow.push(here[0]); list.svg.push(here[1]); list.motion.push(here[2]);
  }
  between(steps(list.frame).slice(1), 6.66, 6.67);
  between(steps(list.shadow).slice(1), 3.33, 3.34);
  between(steps(list.svg).slice(1), 3.33, 3.34);
  const moving = steps(list.motion).filter((step) => step > 0);
  assert.ok(moving.length >= 29 && moving.length <= 30, `moved in ${moving.length} frames`);
  between(moving, 3.33, 3.34);
  const finished = await stage.page.evaluate(() => window.finishedAt);
  assert.ok(Math.abs(finished - 1300) < 40, `finished at ${finished}`);
  await stage.close();
});

test('a video shows one new picture per frame and ends once', async (t) => {
  numbers = await film(t);
  const stage = await open('parts.html');
  const shown = [];
  for (let i = 0; i < 35; i++) {
    await stage.step();
    shown.push(await brightness(stage));
  }
  const rising = steps(shown.slice(0, 29));
  assert.ok(rising.every((step) => step > 0), `every picture is new: ${shown}`);
  assert.equal(await stage.page.evaluate(() => window.ended), 1);
  await stage.close();
});

test('a page that blocks for 300 ms in every frame still moves evenly', async () => {
  const stage = await open('slow.html');
  const css = []; const raf = [];
  const begin = Date.now();
  for (let i = 0; i < 12; i++) {
    await stage.step();
    const [a, b] = await stage.page.evaluate(() => [new DOMMatrix(getComputedStyle(document.getElementById('css')).transform).m41, parseFloat(document.getElementById('raf').style.left)]);
    css.push(a); raf.push(b);
  }
  assert.ok(Date.now() - begin > 12 * 290, 'the page really was slow');
  assert.equal(await stage.page.evaluate(() => window.burnt), 12);
  between(steps(css), 6.66, 6.67);
  between(steps(raf), 6.66, 6.67);
  await stage.close();
});

test('what starts while the page loads is filmed from its first moment, however late the first step comes', async (t) => {
  numbers = await film(t);
  const stage = await open('late.html');
  await new Promise((resolve) => { setTimeout(resolve, 1500); });       // longer than all three last
  const css = []; const transition = []; const shown = [];
  for (let i = 0; i < 9; i++) {
    await stage.step();
    const [a, b] = await stage.page.evaluate(() => [new DOMMatrix(getComputedStyle(document.getElementById('css')).transform).m41, parseFloat(getComputedStyle(document.getElementById('tr')).left)]);
    css.push(a + 90); transition.push(b); shown.push(await brightness(stage));
  }
  between(steps([0, ...css]), 9.99, 10.01);
  between(steps([0, ...transition]), 9.99, 10.01);
  assert.ok(shown[0] < 40 && steps(shown).every((step) => step > 0), `the video starts at its beginning: ${shown}`);
  await stage.close();
});

const brightness = (stage) => stage.page.evaluate(() => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d'); pen.drawImage(document.getElementById('video'), 32, 32, 1, 1, 0, 0, 1, 1);
  return pen.getImageData(0, 0, 1, 1).data[0];
});

// One second of video in which every picture is a little brighter than the one before.
async function film(t) {
  const file = join(scratch(t), 'numbers.webm');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', "nullsrc=s=64x64:r=30:d=1,geq=lum='20+N*7':cb=128:cr=128", '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '10', '-pix_fmt', 'yuv420p', file]);
  return readFileSync(file);
}
