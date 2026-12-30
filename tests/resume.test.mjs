import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertSamePictures, ns, scratch, serveSite, start, writePlan } from './helpers.mjs';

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
  const state = () => JSON.parse(readFileSync(join(broken, '16x9/shoot.json'), 'utf8'));
  const first = state();
  assert.ok(first.date > 0 && first.seconds > 0, 'date and time spent survive the crash');

  const { code, json, stdout } = await ns(['shoot', plan, '--local', '--out', broken, '--json']);
  assert.equal(code, 0, stdout);
  assert.ok(json.already >= 13 && json.taken + json.already === 60, stdout);
  assert.equal(state().date, first.date, 'the page sees the same date');
  assert.ok(state().seconds > first.seconds);
  for (const scene of ['clocks', 'curve']) {
    const files = await assertSamePictures(join(whole, '16x9/frames', scene), join(broken, '16x9/frames', scene));
    assert.equal(files.length, 30);
  }
  assert.match((await ns(['status', '--out', broken])).stdout, /60 of 60 frames, finished/);
});

test('stopping a shoot: Chrome goes too, and the next run goes on', async (t) => {
  const home = scratch(t); const out = join(home, 'out');
  const plan = writePlan(home, { url: `${site.url}/`, ready: { wait: 0.1 }, scenes: [{ id: 'one', seconds: 2, move: { type: 'hold' } }], order: ['one'] });
  const begun = await ns(['shoot', plan, ...ALLOW, '--out', out, '--background', '--json']);
  while (pictures(join(out, '16x9/frames/one')).length < 3) await new Promise((resolve) => { setTimeout(resolve, 20); });
  const twice = await ns(['shoot', plan, '--local', '--out', out, '--background']);
  assert.equal(twice.code, 1);
  assert.match(twice.stderr, /already working/);
  process.kill(begun.json.pid, 'SIGTERM');
  const { code, json } = await ns(['status', '--out', out, '--wait', '60', '--json']);
  assert.deepEqual([code, json.ok, json.state], [1, false, 'interrupted']);
  // Windows ends a process without asking it, so the count in "status" may be a second old. The pictures are what counts.
  const taken = pictures(join(out, '16x9/frames/one')).length;
  assert.ok(taken >= 3 && taken < 60 && json.done <= taken, `${taken} on disk, ${json.done} reported`);
  const next = await ns(['shoot', plan, '--local', '--out', out, '--json']);
  assert.equal(next.code, 0, next.stdout);
  assert.ok(next.json.already >= 3 && next.json.taken + next.json.already === 60);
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
