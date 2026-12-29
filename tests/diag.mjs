// Temporary: compares browser options on the CI machines. Removed again before the first release.
import { chromium } from '../skills/now-showing/scripts/node_modules/playwright-core/index.mjs';
import { createHash } from 'node:crypto';
import { findChrome } from '../skills/now-showing/scripts/lib/browser.mjs';
import { openStage } from '../skills/now-showing/scripts/lib/stage.mjs';
import { serveSite } from './helpers.mjs';
const base = ['--autoplay-policy=no-user-gesture-required', '--disable-smooth-scrolling', '--disable-site-isolation-trials', '--force-color-profile=srgb', '--disable-lcd-text', '--mute-audio', '--hide-scrollbars', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const patch = ['--disable-partial-raster', '--ui-disable-partial-swap', '--disable-checker-imaging', '--disable-threaded-animation'];
const all = [...patch, '--run-all-compositor-stages-before-draw', '--disable-new-content-rendering-timeout'];
const cpu = '--disable-gpu-rasterization';
const sets = { 'patch, cpu': [...base, ...patch, cpu], 'all, cpu': [...base, ...all, cpu], 'patch, cpu, no gpu compositing': [...base, ...patch, cpu, '--disable-gpu-compositing'] };
const site = await serveSite();
async function once(args) {
  const browser = await chromium.launch({ executablePath: findChrome(), args, chromiumSandbox: false });
  const begin = Date.now();
  const stage = await openStage(browser, { url: `${site.url}/`, width: 1920, height: 1080, local: true, hide: ['#cookie-banner'] });
  const loaded = Date.now() - begin;
  await stage.ready({ wait: 300 }); await stage.scrollTo(300);
  const hashes = [];
  for (let i = 0; i < 6; i++) {
    await stage.step(stage.frameMs, { camera: () => stage.scrollTo(300 + i * 12.3) });
    hashes.push(createHash('sha256').update(await stage.shot({ quality: 95 })).digest('hex').slice(0, 5));
  }
  await stage.scrollTo(await stage.page.evaluate(() => document.getElementById('surface').getBoundingClientRect().top + scrollY)); await stage.run(500);
  const water = createHash('sha256').update(await stage.shot({ quality: 95 })).digest('hex').slice(0, 5);
  const renderer = await stage.page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl'); return gl ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL) : 'NO WEBGL'; });
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  await browser.close();
  return { hashes: `${hashes.join(' ')} webgl ${water}`, ms: Date.now() - begin - loaded, loaded, gpu: `${gpu.featureStatus.gpu_compositing} ${gpu.featureStatus.rasterization} ${renderer}` };
}
for (const [name, args] of Object.entries(sets)) {
  const seen = new Map(); const times = []; let gpu;
  for (let round = 0; round < 4; round++) {
    for (const run of await Promise.all([once(args), once(args)])) { seen.set(run.hashes, (seen.get(run.hashes) ?? 0) + 1); times.push(`${run.loaded}+${run.ms}`); gpu = run.gpu; }
  }
  console.log(`DIAG ${name}: ${gpu}, times ${times.join(' ')}`);
  for (const [hashes, count] of seen) console.log(`DIAG   ${count}x ${hashes}`);
}
await site.close();
