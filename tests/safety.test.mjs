import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '../demo/serve.mjs';
import { launchBrowser } from '../skills/now-showing/scripts/lib/browser.mjs';
import { isPrivateIp } from '../skills/now-showing/scripts/lib/net.mjs';
import { Output } from '../skills/now-showing/scripts/lib/out.mjs';
import { openStage } from '../skills/now-showing/scripts/lib/stage.mjs';
import { FIXTURES, ns, scratch, serveFixtures, writePlan } from './helpers.mjs';

let foreign; let server; let browser;
before(async () => {
  foreign = await serve(FIXTURES);
  const redirect = (to) => (request, response) => response.writeHead(302, { location: to }).end();
  const page = (html) => (request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(html);
  server = await serveFixtures({
    foreign: foreign.url,
    routes: {
      '/to-foreign': redirect(`${foreign.url}/landing`), '/to-private': redirect('http://10.1.2.3/secret'),
      '/second': page('<h1>Second page</h1>'), '/favicon.ico': page(''),
      '/embeds-foreign-post': page(`<form id=f method=post action="${foreign.url}/post" target=i></form><iframe name=i></iframe><script>setTimeout(()=>f.submit(),50)</script>`),
    },
  });
  browser = await launchBrowser();
});
after(async () => { await browser?.close(); await server?.close(); await foreign?.close(); });

const plan = (extra = {}) => ({ url: `${server.url}/pushy.html`, ready: { wait: 0 }, scenes: [{ id: 'one', seconds: 0.2, move: { type: 'hold' } }], order: ['one'], ...extra });

test('nothing is filmed without the permission, and it is asked once per address', async (t) => {
  const home = scratch(t); const out = join(home, 'out'); const file = writePlan(home, plan());
  const visits = server.seen.length;
  for (const args of [['shoot', file], ['preview', file], ['all', file], ['scout', plan().url]]) {
    const refused = await ns([...args, '--local', '--out', out]);
    assert.equal(refused.code, 4, refused.stdout);
    assert.match(refused.stderr, /--i-may-film-this/);
  }
  assert.equal(server.seen.length, visits, 'the page was not even opened');
  assert.equal((await ns(['shoot', file, '--local', '--i-may-film-this', '--out', out])).code, 0);
  assert.equal((await ns(['shoot', file, '--local', '--out', out])).code, 0, 'the second time it is known');
  const other = writePlan(home, plan({ url: `${foreign.url}/warn.html` }), 'other.json');
  assert.equal((await ns(['shoot', other, '--local', '--out', out])).code, 4, 'another address needs its own');
});

test('forms are never sent, foreign addresses never opened, no window and no download', async () => {
  const stage = await openStage(browser, { url: plan().url, width: 800, height: 600, local: true });
  const downloads = [];
  stage.page.on('download', (d) => downloads.push(d));
  const from = server.seen.length;
  await stage.run(1500);
  assert.ok(await stage.page.evaluate(() => step) >= 14, 'the page is still the same one and still runs');
  assert.deepEqual(foreign.seen.map((r) => r.path), [], 'the foreign server was never asked');
  assert.deepEqual(server.seen.slice(from).map((r) => `${r.method} ${r.path}`), []);
  assert.equal(stage.context.pages().length, 1);
  assert.equal(downloads.length, 0);
  assert.ok(stage.refused.some((r) => r.reason === 'another site' && r.url.endsWith('/moved')));
  await stage.close();
});

test('a form cannot be sent from inside a frame either', async () => {
  const stage = await openStage(browser, { url: `${server.url}/embeds-foreign-post`, width: 400, height: 300, local: true });
  await stage.run(300);
  assert.equal(foreign.seen.length, 0);
  await stage.close();
});

describe('clicks', () => {
  const click = (element, confirmed = true) => plan({ scenes: [{ id: 'one', seconds: 0.4, move: { type: 'click', element, at: 0.1, ...(confirmed !== null && { confirmed }) } }] });
  test('an element the user has confirmed is clicked and listed in the proof', async (t) => {
    const home = scratch(t); const out = join(home, 'out');
    const { code, json, stdout } = await ns(['all', writePlan(home, click('#plain')), '--local', '--i-may-film-this', '--out', out, '--json']);
    assert.equal(code, 0, stdout);
    assert.deepEqual(json.proof.clicks, [{ scene: 'one', element: '#plain', at: 0.1 }]);
    assert.match(readFileSync(join(out, '16x9/proof.md'), 'utf8'), /`#plain` in scene one/);
  });
  test('without the confirmation the plan is refused', async (t) => {
    const home = scratch(t);
    for (const value of [false, null]) {
      const { code, stderr } = await ns(['check', writePlan(home, click('#plain', value))]);
      assert.equal(code, 2);
      assert.match(stderr, /confirmed/);
    }
  });
  test('form buttons and fields are refused even when confirmed', async (t) => {
    const home = scratch(t);
    for (const element of ['#send', '#form input']) {
      const { code, stderr } = await ns(['shoot', writePlan(home, click(element)), '--local', '--i-may-film-this', '--out', join(home, 'out')]);
      assert.equal(code, 4, stderr);
      assert.match(stderr, /cannot be clicked/);
    }
  });
});

describe('addresses', () => {
  test('localhost and private networks need --local', async (t) => {
    const out = join(scratch(t), 'out');
    for (const url of [plan().url, 'http://127.0.0.1/', 'http://192.168.1.1/', 'http://[::1]/', 'http://printer.local/', 'http://169.254.169.254/latest/']) {
      const { code, stderr } = await ns(['scout', url, '--i-may-film-this', '--out', out]);
      assert.equal(code, 4, `${url}: ${stderr}`);
      assert.match(stderr, /--local/);
    }
  });
  test('only http and https, no login in the address', async (t) => {
    const out = join(scratch(t), 'out');
    for (const [url, exit] of [['file:///etc/passwd', 4], ['ftp://example.com/', 4], ['https://user:secret@example.com/', 4], ['example.com', 2]]) {
      assert.equal((await ns(['scout', url, '--i-may-film-this', '--out', out])).code, exit, url);
    }
  });
  test('a redirect to a foreign site or into a private network is stopped before it is followed', async () => {
    await assert.rejects(openStage(browser, { url: `${server.url}/to-foreign`, width: 300, height: 200, local: true }), /leads to another site/);
    assert.equal(foreign.seen.length, 0);
    // Pretend the test server is a public one: only the target of the redirect is private.
    const gate = { local: false, allows: async (url) => !isPrivateIp(new URL(url).hostname), assert: async () => {} };
    await assert.rejects(openStage(browser, { url: `${server.url}/to-private`, width: 300, height: 200, gate }), /private network/);
  });
});

describe('the output folder', () => {
  test('a folder with other files in it is not touched', async (t) => {
    const home = scratch(t); const out = join(home, 'mine');
    mkdirSync(out); writeFileSync(join(out, 'letter.txt'), 'important');
    const { code, stderr } = await ns(['shoot', writePlan(home, plan()), '--local', '--i-may-film-this', '--out', out]);
    assert.equal(code, 4);
    assert.match(stderr, /other files/);
    assert.equal(readFileSync(join(out, 'letter.txt'), 'utf8'), 'important');
    assert.ok(!existsSync(join(out, '.now-showing')));
  });
  test('paths that lead out of it are refused', (t) => {
    const out = new Output(join(scratch(t), 'out')).open();
    for (const path of ['../x', 'a/../../x', '/etc/x']) assert.throws(() => out.write(path, 'x'), /outside/);
    assert.throws(() => out.remove('.'), /whole output folder/);
  });
});
