// What a person reads when something is missing or wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findChrome } from '../skills/now-showing/scripts/lib/browser.mjs';
import { missingFfmpeg } from '../skills/now-showing/scripts/lib/ffmpeg.mjs';
import { isOnPage } from '../skills/now-showing/scripts/lib/cards.mjs';
import { ns, scratch, writePlan } from './helpers.mjs';

const plan = () => ({ url: 'http://localhost:1/', scenes: [{ id: 'one', seconds: 1, move: { type: 'hold' } }], cards: [], order: ['one'] });

test('missing ffmpeg: the command for this system is named', async (t) => {
  const home = scratch(t);
  const { code, stderr } = await ns(['preview', writePlan(home, plan()), '--local', '--i-may-film-this', '--out', join(home, 'out')], { env: { FFMPEG_PATH: join(home, 'no-ffmpeg') } });
  assert.equal(code, 3);
  assert.match(stderr, /FFMPEG_PATH points to .*no-ffmpeg/);
  assert.match(missingFfmpeg('ffmpeg').message, /ffmpeg was not found/);
  assert.match(missingFfmpeg('ffmpeg', 'win32').next, /winget install/);
  assert.match(missingFfmpeg('ffmpeg', 'darwin').next, /brew install ffmpeg/);
  assert.match(missingFfmpeg('ffmpeg', 'linux').next, /apt-get install -y ffmpeg/);
});

test('missing Chrome', async (t) => {
  const { code, json } = await ns(['doctor', '--json'], { env: { CHROME_PATH: join(scratch(t), 'no-chrome') } });
  assert.equal(code, 3);
  assert.match(json.checks.find((c) => c.name === 'Chrome').next, /CHROME_PATH/);
  assert.throws(() => findChrome({ env: { PATH: '' }, platform: 'win32' }), (error) => /winget install Google.Chrome/.test(error.next));
});

test('an address that cannot be reached', async (t) => {
  const { code, stderr } = await ns(['scout', 'http://localhost:1/', '--local', '--i-may-film-this', '--out', join(scratch(t), 'out')]);
  assert.equal(code, 5);
  assert.match(stderr, /could not be opened/);
  assert.match(stderr, /Next: /);
});

test('a broken plan: line and field are named', async (t) => {
  const home = scratch(t); const file = join(home, 'trailer.json');
  const say = async (text) => { writeFileSync(file, text); const r = await ns(['check', file]); assert.equal(r.code, 2, r.stdout); return r.stderr; };
  assert.match(await say('{\n  "url": "https://example.com",\n  "scenes": [,]\n}'), /line 3: unexpected ","/);
  assert.match(await say('{\n  "url": "https://example.com"\n  "order": []\n}'), /line 3: expected "," or "}"/);
  assert.match(await say('{\n  "url": "https://example.com'), /line 2: a text is not closed/);
  const wrong = await say(JSON.stringify({
    url: 'https://example.com', format: '1:1', scenes: [{ id: 'one', seconds: 'two', move: { type: 'fly' } }, { id: 'one', seconds: 1, move: { type: 'glide' }, colour: 1 }],
    cards: [{ id: 'long', text: 'This card has far too many words', seconds: 1, source: 'page' }], order: ['one', 'nobody'],
  }, null, 1));
  for (const expected of [
    /line 3, format: must be one of/, /line 7, scenes\[0\]\.seconds: must be a number/, /line 9, scenes\[0\]\.move\.type: must be one of "hold"/,
    /scenes\[1\]\.id: "one" is used twice/, /scenes\[1\]\.move: glide needs either/, /scenes\[1\]\.colour: is not a known field/,
    /cards\[0\]\.text: has 7 words, at most 6/, /order\[1\]: names "nobody"/,
  ]) assert.match(wrong, expected);
  assert.match(await say(JSON.stringify({ ...plan(), scale: 1.7 }, null, 1)), /line \d+, scale: 1\.7 does not divide 1920 x 1080[^]*Use one of 1, 1\.2/);
  assert.match(await say(JSON.stringify({ ...plan(), audio: { file: 'song.wav' } }, null, 1)), /audio\.file: there is no sound file/);
  assert.match((await ns(['check', join(home, 'nothing.json')])).stderr, /There is no plan/);
});

test('wrong use of the command line', async () => {
  for (const [args, text] of [[['fly'], /There is no command/], [['check'], /needs the path/], [['cut', 'x.json', '--gpu'], /does nothing/], [['check', '--wrong'], /Unknown option/], [['shoot', 'a', 'b'], /too many/], [['scout', 'localhost:4173'], /not a complete web address[^]*http:\/\//]]) {
    const { code, stderr } = await ns(args);
    assert.equal(code, 2, stderr);
    assert.match(stderr, text);
  }
  for (const command of ['doctor', 'scout', 'check', 'preview', 'shoot', 'cut', 'proof', 'all', 'status']) {
    const { code, stdout } = await ns([command, '--help']);
    assert.equal(code, 0);
    assert.match(stdout, /--json/);
  }
});

test('a card may only say what is on the page', () => {
  const lines = ['Clocks that follow the moon', 'Three clocks, one moon'];
  const card = (text, small) => isOnPage({ text, small }, lines, 'https://www.example.com/x');
  assert.ok(card('Three clocks. One moon.'));
  assert.ok(card('Follow the moon', 'example.com'));
  assert.ok(isOnPage({ text: 'Set once a month' }, ['S', 'et', ' once', ' a m', 'onth'], 'https://example.com'), 'a heading cut into letters');
  assert.ok(!card('The best clocks'));
  assert.ok(!card('lock'), 'part of a word is not a word');
  assert.ok(!card('locks that follow'), 'nor at the edge of several words');
  assert.ok(!card('three clocks on'));
  assert.ok(!card('Three clocks', 'other.com'));
});
