import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../demo/serve.mjs';
import { sha256File } from '../skills/now-showing/scripts/lib/out.mjs';

export const NS = fileURLToPath(new URL('../skills/now-showing/scripts/ns.mjs', import.meta.url));
export const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));
export const SITE = fileURLToPath(new URL('../demo/site', import.meta.url));

// The name has a space and umlauts on purpose: paths like this must work everywhere.
export function scratch(t) {
  const folder = mkdtempSync(join(tmpdir(), 'now showing Prüfgerät-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return folder;
}

export const serveSite = (options) => serve(SITE, options);

// Fixtures, with FOREIGN in them replaced by the address of another server.
export function serveFixtures({ foreign = 'http://localhost:9', routes = {} } = {}) {
  const page = (name) => (request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(readFileSync(join(FIXTURES, name), 'utf8').replaceAll('FOREIGN', foreign));
  };
  return serve(FIXTURES, { routes: { '/pushy.html': page('pushy.html'), ...routes } });
}

export function ns(args, { env = {}, cwd } = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [NS, ...args], { env: { ...process.env, ...env }, cwd, maxBuffer: 1e8 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr, json: (() => { try { return JSON.parse(stdout); } catch { return null; } })() });
    });
  });
}

export const start = (args, options = {}) => spawn(process.execPath, [NS, ...args], { stdio: 'ignore', ...options });

export function writePlan(folder, plan, name = 'trailer.json') {
  const file = join(folder, name);
  writeFileSync(file, JSON.stringify(plan, null, 2));
  return file;
}

export const run = (program, args) => new Promise((resolve, reject) => {
  execFile(program, args, { encoding: 'buffer', maxBuffer: 1e9 }, (error, stdout, stderr) => (error ? reject(new Error(String(stderr))) : resolve(stdout)));
});

// Two folders of pictures must be identical. If not, say how much and where they differ.
export async function assertSamePictures(a, b) {
  const list = (folder) => readdirSync(folder).filter((f) => /^\d+\.jpg$/.test(f)).sort();
  assert.deepEqual(list(a), list(b));
  const differences = [];
  for (const file of list(a)) {
    if (sha256File(join(a, file)) === sha256File(join(b, file))) continue;
    const text = String(await run('ffmpeg', ['-v', 'error', '-i', join(a, file), '-i', join(b, file), '-lavfi', '[0:v][1:v]psnr=stats_file=-[o];[0:v][1:v]blend=all_mode=difference,format=gray,bbox=min_val=6,metadata=print:file=-[p]', '-map', '[o]', '-f', 'null', '-', '-map', '[p]', '-f', 'null', '-']));
    const box = Object.fromEntries([...text.matchAll(/bbox\.(\w+)=(\d+)/g)].map((m) => [m[1], m[2]]));
    differences.push(`${file}: ${/psnr_avg:(\S+)/.exec(text)?.[1]} dB, ${box.w ?? 0}x${box.h ?? 0} at ${box.x1 ?? '-'},${box.y1 ?? '-'}`);
  }
  assert.equal(differences.length, 0, `${a} and ${b}\n${differences.join('\n')}`);
  return list(a);
}
