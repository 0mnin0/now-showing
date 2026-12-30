// The whole way from plan to proof, with real files on disk.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { probe } from '../skills/now-showing/scripts/lib/ffmpeg.mjs';
import { sha256File } from '../skills/now-showing/scripts/lib/out.mjs';
import { assertSamePictures, ns, run, scratch, serveSite, writePlan } from './helpers.mjs';

let site;
before(async () => { site = await serveSite(); });
after(async () => { await site?.close(); });

const base = () => ({ url: `${site.url}/`, ready: { wait: 0.3 }, hide: ['#cookie-banner'] });
const ALLOW = ['--local', '--i-may-film-this'];

for (const [format, folder, width, height] of [['16:9', '16x9', 1920, 1080], ['4:5', '4x5', 1080, 1350], ['9:16', '9x16', 1080, 1920]]) {
  test(`${format}: frames, length, size and pixel format are right, and the proof matches the files`, async (t) => {
    const home = scratch(t); const out = join(home, 'Ausgabe für heute');
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=5', join(home, 'Ton é.wav')]);
    const plan = writePlan(home, {
      ...base(), format, audio: { file: 'Ton é.wav', fadeOut: 0.3 },
      scenes: [
        { id: 'opening', seconds: 0.4, move: { type: 'hold' } },
        { id: 'clocks', seconds: 0.4, start: { element: '#clocks' }, move: { type: 'glide', element: '#curve' } },
      ],
      cards: [{ id: 'name', text: 'Low Tide', small: 'clocks', seconds: 0.5, source: 'page' }],
      order: ['opening', 'name', 'clocks'],
    });
    const { code, json, stdout, stderr } = await ns(['all', plan, ...ALLOW, '--out', out, '--json']);
    assert.equal(code, 0, stdout + stderr);
    const film = await probe(join(out, folder, 'trailer.mp4'));
    assert.deepEqual([film.frames, film.width, film.height, film.pixelFormat, film.colorSpace, film.audio], [39, width, height, 'yuv420p', 'bt709', 'aac']);
    assert.ok(Math.abs(film.seconds - 1.3) < 0.034, `${film.seconds} s`);
    assert.deepEqual(json.proof.frames, { total: 39, website: 24, cards: 15 });
    assert.equal(json.proof.cuts, 2);
    assert.deepEqual(json.proof.hidden, [{ selector: '#cookie-banner', elements: 1 }]);
    const written = readFileSync(join(out, folder, 'proof.md'), 'utf8');
    assert.match(written, /Counted by the script from the frames on disk\./);
    assert.ok(readFileSync(join(out, folder, 'trailer.mp4')).indexOf('moov') < readFileSync(join(out, folder, 'trailer.mp4')).indexOf('mdat'), 'faststart');
    assert.equal((await ns(['proof', '--verify', '--out', out])).code, 0);
    if (format !== '16:9') return;
    // Somebody swaps one picture.
    const frames = join(out, folder, 'frames');
    copyFileSync(join(frames, 'opening', '00001.jpg'), join(frames, 'clocks', '00007.jpg'));
    const swapped = await ns(['proof', '--verify', '--out', out]);
    assert.equal(swapped.code, 1);
    assert.match(swapped.stderr, /frame 34 is not the one that was counted/);
    const again = await ns(['proof', plan, '--out', out]);
    assert.equal(again.code, 1, 'a new proof is refused as well');
    assert.match(again.stderr, /not one the camera took/);
  });
}

test('the proof holds only for the film that was cut from these pictures', async (t) => {
  const home = scratch(t); const out = join(home, 'out');
  const scenes = [{ id: 'one', seconds: 0.2, move: { type: 'hold' } }, { id: 'two', seconds: 0.2, start: { scroll: 700 }, move: { type: 'hold' } }];
  const plan = (order, more = {}) => writePlan(home, { ...base(), scenes, order, ...more });
  const does = async (command, file, ...more) => ns([command, file, '--out', out, ...more]);
  assert.equal((await does('all', plan(['one', 'two']), ...ALLOW)).code, 0);

  const turned = await does('proof', plan(['two', 'one']));
  assert.equal(turned.code, 1, 'same number of pictures, other order');
  assert.match(turned.stderr, /other pictures, or in another order[^]*Run "cut" again/);
  assert.equal((await does('cut', plan(['two', 'one']))).code, 0);
  assert.equal((await does('proof', plan(['two', 'one']))).code, 0);

  for (const command of ['cut', 'proof']) {
    const other = await does(command, plan(['two', 'one'], { hide: ['h1'] }));
    assert.equal(other.code, 1, 'the pictures belong to another plan');
    assert.match(other.stderr, /another version of the plan/);
  }
  // Filmed anew, but the old film is still lying there.
  const changed = plan(['two', 'one'], { hide: ['#cookie-banner', 'h1', '#nothing-like-this'] });
  const shot = await does('shoot', changed, '--local');
  assert.equal(shot.code, 0, shot.stderr);
  assert.match(shot.stdout + shot.stderr, /"#nothing-like-this" in "hide" matched nothing/);
  assert.match((await does('proof', changed)).stderr, /Run "cut" again/);

  const estimate = await does('shoot', changed, '--local', '--estimate');
  assert.match(estimate.stdout, /nothing left to film/);
  assert.match((await ns(['status', '--out', out])).stdout, /12 of 12 frames, finished/);
  // An estimate leaves everything as it is, even with a changed card and with --fresh.
  const card = (text) => writePlan(home, { ...base(), scenes: scenes.slice(0, 1), cards: [{ id: 'word', text, seconds: 0.5, source: 'page' }], order: ['one', 'word'] }, 'card.json');
  assert.equal((await does('all', card('Low Tide'), '--local')).code, 0);
  const before = readFileSync(join(out, '16x9/frames/word/scene.json'), 'utf8');
  assert.match((await does('shoot', card('One moon'), '--local', '--estimate')).stdout, /Only title cards are missing/);
  assert.match((await does('shoot', card('One moon'), '--local', '--estimate', '--fresh')).stdout, /per frame measured/);
  assert.equal(readFileSync(join(out, '16x9/frames/word/scene.json'), 'utf8'), before);
  assert.equal((await does('proof', card('Low Tide'))).code, 0);
  assert.match((await does('proof', card('One moon'))).stderr, /another version of the plan/);
  assert.equal((await does('shoot', card('One moon'), '--local', '--json')).json.taken, 15);
  assert.equal((await does('shoot', changed, '--local', '--estimate', '--background')).code, 2);

  const fresh = await does('shoot', changed, '--local', '--fresh', '--json');
  assert.equal(fresh.json.taken, 12);

  // proof.md is what people read, so it is checked too.
  assert.equal((await does('cut', changed)).code, 0);
  assert.equal((await does('proof', changed)).code, 0);
  const readable = join(out, '16x9', 'proof.md');
  writeFileSync(readable, readFileSync(readable, 'utf8').replace('**12**', '**1200**'));
  assert.match((await ns(['proof', '--verify', '--out', out])).stderr, /proof\.md does not say/);
});

test('the same scene twice gives the same pictures', async (t) => {
  const home = scratch(t);
  const plan = writePlan(home, {
    ...base(),
    scenes: [
      { id: 'clocks', seconds: 0.6, start: { scroll: 300 }, move: { type: 'glide', to: 900 } },
      { id: 'curve', seconds: 0.4, start: { element: '#tide' }, move: { type: 'push', element: '#tide', zoom: 1.6 } },
      { id: 'film', seconds: 0.4, start: { element: '#film' }, move: { type: 'hold' } },
      { id: 'surface', seconds: 0.4, start: { element: '#surface' }, move: { type: 'hold' } },
    ],
    order: ['clocks', 'curve', 'film', 'surface'],
  });
  const [a, b] = [join(home, 'a'), join(home, 'b')];
  for (const out of [a, b]) { const r = await ns(['shoot', plan, ...ALLOW, '--out', out]); assert.equal(r.code, 0, r.stderr); }
  for (const scene of ['clocks', 'curve', 'film']) {
    const folder = join(a, '16x9', 'frames', scene);
    const files = await assertSamePictures(folder, join(b, '16x9', 'frames', scene));
    assert.ok(new Set(files.map((file) => sha256File(join(folder, file)))).size > 8, `${scene} really moves`);
  }
  // WebGL may differ a little between two runs. Measured with ffmpeg: 'inf' means identical.
  const compare = String(await run('ffmpeg', ['-v', 'error', '-framerate', '30', '-i', join(a, '16x9/frames/surface/%05d.jpg'), '-framerate', '30', '-i', join(b, '16x9/frames/surface/%05d.jpg'), '-lavfi', 'psnr=stats_file=-', '-f', 'null', '-']));
  const worst = Math.min(...[...compare.matchAll(/psnr_avg:(\S+)/g)].map((m) => (m[1] === 'inf' ? 99 : Number(m[1]))));
  t.diagnostic(`WebGL scene, worst frame: ${worst === 99 ? 'identical' : `${worst} dB`}`);
  assert.ok(worst > 40, `${worst} dB`);
});

test('a changed plan films only the changed scene again', async (t) => {
  const home = scratch(t); const out = join(home, 'out');
  const plan = { ...base(), scenes: [{ id: 'one', seconds: 0.2, move: { type: 'hold' } }, { id: 'two', seconds: 0.2, start: { scroll: 700 }, move: { type: 'hold' } }], order: ['one', 'two'] };
  await ns(['shoot', writePlan(home, plan), ...ALLOW, '--out', out]);
  plan.scenes[1].seconds = 0.3;
  plan.order.reverse();
  const { json } = await ns(['shoot', writePlan(home, plan), '--local', '--out', out, '--json']);
  assert.deepEqual([json.taken, json.already], [9, 6]);
});

test('the preview has half the size and ten frames per second', async (t) => {
  const home = scratch(t); const out = join(home, 'out');
  const plan = writePlan(home, { ...base(), scenes: [{ id: 'one', seconds: 1, move: { type: 'hold' } }], order: ['one'] });
  const { code, json, stdout } = await ns(['preview', plan, ...ALLOW, '--out', out, '--json']);
  assert.equal(code, 0, stdout);
  assert.deepEqual([json.film.width, json.film.height, json.film.frames], [960, 540, 10]);
  assert.ok(existsSync(join(out, '16x9', 'preview', 'preview.mp4')));
  const upright = await ns(['preview', writePlan(home, { ...base(), format: '4:5', scenes: [{ id: 'one', seconds: 0.3, move: { type: 'hold' } }], order: ['one'] }, 'upright.json'), '--local', '--out', out, '--json']);
  assert.equal(upright.code, 0, upright.stdout);
  assert.deepEqual([upright.json.film.width, upright.json.film.height, upright.json.film.frames], [540, 674, 3]);
  // The preview shows the same moments as every third picture of the real shoot.
  await ns(['shoot', plan, '--local', '--out', out]);
  const psnr = String(await run('ffmpeg', ['-v', 'error', '-i', join(out, '16x9/preview/frames/one/00008.jpg'), '-i', join(out, '16x9/frames/one/00022.jpg'), '-lavfi', '[1:v]scale=960:540:flags=area[b];[0:v][b]psnr=stats_file=-', '-f', 'null', '-']));
  assert.ok(Number(/psnr_avg:(\S+)/.exec(psnr)[1]) > 30, psnr);
});

test('a proof in another folder can check the film alone', async (t) => {
  const home = scratch(t); const out = join(home, 'out');
  const plan = writePlan(home, { ...base(), scenes: [{ id: 'one', seconds: 0.2, move: { type: 'hold' } }], order: ['one'] });
  assert.equal((await ns(['all', plan, ...ALLOW, '--out', out])).code, 0);
  const copy = join(home, 'copy');
  cpSync(join(out, '16x9'), copy, { recursive: true, filter: (path) => !path.includes('frames') });
  assert.match((await ns(['proof', '--verify', join(copy, 'proof.json')])).stderr, /--video-only/);
  assert.equal((await ns(['proof', '--verify', '--video-only', join(copy, 'proof.json')])).code, 0);
  writeFileSync(join(copy, 'trailer.mp4'), readFileSync(join(copy, 'trailer.mp4')).subarray(0, -10));
  assert.equal((await ns(['proof', '--verify', '--video-only', join(copy, 'proof.json')])).code, 1);
});
