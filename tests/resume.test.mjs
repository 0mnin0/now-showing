import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sha256File } from '../skills/now-showing/scripts/lib/out.mjs';
import { ns, scratch, serveSite, start, writePlan } from './helpers.mjs';

let site;
before(async () => { site = await serveSite(); });
after(async () => { await site?.close(); });
const ALLOW = ['--local', '--i-may-film-this'];
const pictures = (folder) => (existsSync(folder) ? readdirSync(folder).filter((f) => /^\d+\.jpg$/.test(f)).sort() : []);

test('continuing after a crash gives the same pictures as a run without one', async (t) => {
  const home = scratch(t);
  const plan = writePlan(home, {
    url: `${site.url}/`, ready: { wait: 0.3 }, hide: ['#cookie-banner'],
    scenes: [{ id: 'clocks', seconds: 1, start: { scroll: 300 }, move: { type: 'glide', to: 1000 } }, { id: 'curve', seconds: 1, start: { element: '#tide' }, move: { type: 'hold' } }],
    order: ['clocks', 'curve'],
  });
  const whole = join(home, 'whole'); const broken = join(home, 'broken');
  assert.equal((await ns(['shoot', plan, ...ALLOW, '--out', whole])).code, 0);

  const child = start(['shoot', plan, ...ALLOW, '--out', broken]);
  const gone = new Promise((resolve) => { child.once('exit', resolve); });
  const count = () => pictures(join(broken, '16x9/frames/clocks')).length + pictures(join(broken, '16x9/frames/curve')).length;
  while (count() < 14 && child.exitCode === null) await new Promise((resolve) => { setTimeout(resolve, 10); });
  child.kill('SIGKILL');
  await gone;
  const before = count();
  assert.ok(before >= 14 && before < 60, `stopped after ${before} pictures`);
  assert.match((await ns(['status', '--out', broken])).stdout, /interrupted/);

  const { code, json, stdout } = await ns(['shoot', plan, '--local', '--out', broken, '--json']);
  assert.equal(code, 0, stdout);
  assert.ok(json.already >= 13 && json.taken + json.already === 60, stdout);
  for (const scene of ['clocks', 'curve']) {
    const files = pictures(join(whole, '16x9/frames', scene));
    assert.equal(files.length, 30);
    for (const file of files) assert.equal(sha256File(join(broken, '16x9/frames', scene, file)), sha256File(join(whole, '16x9/frames', scene, file)), `${scene}/${file}`);
  }
  assert.match((await ns(['status', '--out', broken])).stdout, /60 of 60 frames, finished/);
});

test('filming in the background can be watched with status', async (t) => {
  const home = scratch(t); const out = join(home, 'out');
  const plan = writePlan(home, { url: `${site.url}/`, ready: { wait: 0.1 }, scenes: [{ id: 'one', seconds: 0.5, move: { type: 'hold' } }], order: ['one'] });
  const begun = await ns(['all', plan, ...ALLOW, '--out', out, '--background', '--json']);
  assert.equal(begun.code, 0, begun.stdout);
  const { json } = await ns(['status', '--out', out, '--wait', '90', '--json']);
  assert.equal(json.state, 'done', JSON.stringify(json));
  assert.ok(existsSync(join(out, '16x9', 'proof.json')));
});
