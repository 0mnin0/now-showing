// Finds the installed Chrome or Chromium and starts it with a fresh, empty profile.
import { accessSync, constants, existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDoor } from './door.mjs';
import { NsError, EXIT } from './errors.mjs';
import { createGate } from './net.mjs';

export async function loadPlaywright() {
  try {
    return (await import('playwright-core')).chromium;
  } catch {
    const folder = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
    throw new NsError('The one dependency, playwright-core, is not installed yet.', {
      next: `Run: npm install --omit=dev --prefix "${folder}"`, exit: EXIT.missing,
    });
  }
}

function candidates(env, platform) {
  const list = [];
  if (platform === 'win32') {
    for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)) {
      list.push(join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'), join(base, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (platform === 'darwin') {
    for (const base of ['/Applications', join(env.HOME || '', 'Applications')]) {
      list.push(join(base, 'Google Chrome.app/Contents/MacOS/Google Chrome'), join(base, 'Chromium.app/Contents/MacOS/Chromium'));
    }
  } else {
    const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
    for (const name of names) for (const folder of (env.PATH || '').split(delimiter).filter(Boolean)) list.push(join(folder, name));
    list.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
      '/opt/google/chrome/chrome', '/snap/bin/chromium');
  }
  return list;
}

const installHint = {
  win32: 'Install it with: winget install Google.Chrome',
  darwin: 'Install it with: brew install --cask google-chrome',
  linux: 'Install it with: sudo apt-get install -y chromium (Debian, Ubuntu) or from https://www.google.com/chrome/',
};

export function findChrome({ env = process.env, platform = process.platform } = {}) {
  if (env.CHROME_PATH) {
    if (existsSync(env.CHROME_PATH)) return env.CHROME_PATH;
    throw new NsError(`CHROME_PATH points to "${env.CHROME_PATH}", but there is no file there.`, {
      next: 'Correct CHROME_PATH or remove it so the usual places are searched.', exit: EXIT.missing,
    });
  }
  for (const path of candidates(env, platform)) {
    try { accessSync(path, platform === 'win32' ? constants.F_OK : constants.X_OK); return path; } catch { /* next one */ }
  }
  throw new NsError('Chrome or Chromium was not found on this computer.', {
    next: `${installHint[platform] || installHint.linux}. If it is somewhere unusual, set CHROME_PATH to the program file.`,
    exit: EXIT.missing,
  });
}

// `local` opens the way to this computer and private networks; without it everything goes through the door.
export async function launchBrowser({ gpu = false, local = false, gate, door: doorOptions, sandbox, signals = true } = {}) {
  const chromium = await loadPlaywright();
  const executablePath = findChrome();
  const root = process.platform === 'linux' && process.getuid?.() === 0;
  const args = [
    '--autoplay-policy=no-user-gesture-required',
    '--disable-smooth-scrolling',          // the browser's own smooth scrolling runs in real time
    '--disable-site-isolation-trials',     // keeps iframes where the address check can see them
    '--force-color-profile=srgb',
    '--disable-lcd-text',                  // coloured edges on letters belong on a monitor, not in a film
    // Letters are drawn by the processor: a graphics driver rounds them differently from run to run.
    '--disable-gpu-rasterization',
    // Every picture is drawn whole and in the same order, never patched from the one before.
    '--disable-partial-raster',
    '--ui-disable-partial-swap',
    '--disable-checker-imaging',
    '--disable-threaded-animation',
    '--mute-audio',
    '--hide-scrollbars',
  ];
  if (!gpu) args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--disable-gpu-compositing');            // without a graphics card the detour over a driver only costs time
  let door = null;
  if (!local) {
    door = await openDoor(gate ?? createGate(), doorOptions);
    args.push(`--proxy-server=http://127.0.0.1:${door.port}`, '--proxy-bypass-list=<-loopback>',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic');   // video calls and QUIC would go around it
  }
  try {
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: sandbox ?? !(root || process.env.NS_NO_SANDBOX === '1'),
      args, handleSIGINT: signals, handleSIGTERM: signals, handleSIGHUP: signals,
    });
    browser.once('disconnected', () => door?.close());
    return browser;
  } catch (error) {
    door?.close();
    const text = String(error.message);
    const sandboxTrouble = /sandbox/i.test(text) && !/no-sandbox/.test(text);
    throw new NsError(`Chrome did not start (${executablePath}).`, {
      next: sandboxTrouble
        ? 'This system does not let Chrome build its sandbox. Inside a container you trust, set NS_NO_SANDBOX=1 and try again.'
        : 'Start Chrome once by hand to see whether it works, or set CHROME_PATH to another Chrome or Chromium.',
      exit: EXIT.missing,
      details: text.split('\n').filter((line) => line.trim() && !/<launching>|^\s*- --|--[a-z-]+=.*--[a-z-]+=/.test(line)).slice(0, 6).join('\n'),
    });
  }
}

// What actually draws: asked from WebGL, not guessed from the options.
export async function describeRenderer(browser) {
  const page = await browser.newPage();
  try {
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl');
      if (!gl) return null;
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    });
    return { renderer, gpu: Boolean(renderer) && !/swiftshader|llvmpipe|software|basic render/i.test(renderer) };
  } finally { await page.close(); }
}
