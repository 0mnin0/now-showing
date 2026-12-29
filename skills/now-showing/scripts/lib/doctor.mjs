import { describeRenderer, findChrome, launchBrowser, loadPlaywright } from './browser.mjs';
import { versionOf } from './ffmpeg.mjs';

export async function doctor() {
  const checks = [];
  const check = async (name, look) => {
    try { checks.push({ name, ok: true, found: await look() }); } catch (error) {
      checks.push({ name, ok: false, found: error.message, next: error.next || undefined });
    }
    return checks[checks.length - 1].ok;
  };
  await check('Node', () => {
    const [major] = process.versions.node.split('.').map(Number);
    if (major < 20) throw Object.assign(new Error(`${process.version} is too old`), { next: 'Install Node 20 or newer from https://nodejs.org' });
    return process.version;
  });
  const driver = await check('playwright-core', async () => { await loadPlaywright(); return 'installed'; });
  const chrome = await check('Chrome', () => findChrome());
  if (driver && chrome) {
    await check('Drawing', async () => {
      const browser = await launchBrowser({ gpu: true });
      try {
        const { renderer, gpu } = await describeRenderer(browser);
        return `Chrome ${browser.version()}, ${gpu ? `graphics card available with --gpu (${renderer})` : 'no graphics card found, pictures are drawn in software (slower, same result)'}`;
      } finally { await browser.close(); }
    });
  }
  for (const name of ['ffmpeg', 'ffprobe']) await check(name, () => versionOf(name));
  return { ready: checks.every((c) => c.ok), checks };
}
