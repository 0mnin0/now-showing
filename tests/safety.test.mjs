import { createSocket } from 'node:dgram';
import { connect } from 'node:net';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '../demo/serve.mjs';
import { launchBrowser } from '../skills/now-showing/scripts/lib/browser.mjs';
import { openDoor, upstreamFor } from '../skills/now-showing/scripts/lib/door.mjs';
import { createGate, isPrivateIp } from '../skills/now-showing/scripts/lib/net.mjs';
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
      '/wrapped': page('<title>x</title><div id=wrap style="display:grid;width:300px;height:200px"><form><button style="width:300px;height:200px">Send</button></form></div>'),
      '/second': page('<h1>Second page</h1>'), '/favicon.ico': page(''),
      '/embeds-foreign-post': page(`<form id=f method=post action="${foreign.url}/post" target=i></form><iframe name=i></iframe><script>setTimeout(()=>f.submit(),50)</script>`),
    },
  });
  browser = await launchBrowser({ local: true });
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
    // The named element is only a wrapper; under the pointer lies the button of a form.
    const { code, stderr } = await ns(['shoot', writePlan(home, { ...click('#wrap'), url: `${server.url}/wrapped` }), '--local', '--i-may-film-this', '--out', join(home, 'out')]);
    assert.equal(code, 4, stderr);
    assert.match(stderr, /would submit or empty a form/);
  });
  test('a click without a moment happens in a short scene too', async (t) => {
    const home = scratch(t);
    const short = plan({ scenes: [{ id: 'one', seconds: 0.4, move: { type: 'click', element: '#plain', confirmed: true } }] });
    const { code, json, stdout } = await ns(['all', writePlan(home, short), '--local', '--i-may-film-this', '--out', join(home, 'out'), '--json']);
    assert.equal(code, 0, stdout);
    assert.deepEqual(json.proof.clicks, [{ scene: 'one', element: '#plain', at: 0.2 }]);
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

describe('the door to the network', () => {
  // A page on a public address that tries everything to reach this computer. Its name leads, in this
  // test only, to a public address, and that address to the test server.
  const PUBLIC = '203.0.113.5';
  const gate = () => createGate({ find: async (host) => { if (host === 'public.test') return [{ address: PUBLIC, family: 4 }]; throw new Error('no such name'); } });
  const pushy = (secret, udp) => `<title>public</title><h1>Public</h1>
    <script type="speculationrules">{"prefetch":[{"source":"list","urls":["http://127.0.0.1:${secret}/prefetch"],"eagerness":"immediate"}],"prerender":[{"source":"list","urls":["/prerender"],"eagerness":"immediate"}]}</script>
    <img src="http://127.0.0.1:${secret}/image"><img src="http://[::1]:${secret}/image6"><iframe src="http://localhost:${secret}/frame"></iframe><link rel="preconnect" href="http://127.0.0.1:${secret}">
    <script>
      window.ended = 0;
      const socket = (url) => { const s = new WebSocket(url); s.onerror = s.onclose = () => { ended++; }; };
      socket('ws://127.0.0.1:${secret}/socket'); socket('ws://localhost:${secret}/socket-name');
      const text = "try { new WebSocket('ws://127.0.0.1:${secret}/worker-socket') } catch {} fetch('http://127.0.0.1:${secret}/worker', { mode: 'no-cors' }).catch(() => {})";
      new Worker(URL.createObjectURL(new Blob([text])));
      new SharedWorker('/shared.js');
      const call = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp}' }] });
      call.createDataChannel('x'); call.createOffer().then((offer) => call.setLocalDescription(offer));
    </script>`;

  test('no page, worker, socket, call or prefetch reaches this computer without --local', async () => {
    const touched = [];
    const packets = [];
    const udp = createSocket('udp4', (message) => packets.push(message.length));
    await new Promise((resolve) => { udp.bind(0, '127.0.0.1', resolve); });
    const secret = await serve(FIXTURES);
    const inner = await serve(FIXTURES, { routes: {
      '/': (q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(pushy(secret.port, udp.address().port)),
      '/prerender': (q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(pushy(secret.port, udp.address().port)),
      '/shared.js': (q, r) => r.writeHead(200, { 'content-type': 'text/javascript' }).end(`fetch('http://127.0.0.1:${secret.port}/shared', { mode: 'no-cors' }).catch(() => {}); try { new WebSocket('ws://127.0.0.1:${secret.port}/shared-socket') } catch {}`),
    } });
    const dial = (port, address) => { touched.push(address); return connect(address === PUBLIC ? inner.port : port, '127.0.0.1'); };
    const closed = gate();
    const guarded = await launchBrowser({ gate: closed, door: { dial, env: {} } });
    try {
      const stage = await openStage(guarded, { url: 'http://public.test/', width: 400, height: 300, gate: closed });
      assert.equal(await stage.page.textContent('h1'), 'Public', 'the page itself arrives through the door');
      await stage.run(500);
      await stage.page.waitForFunction(() => window.ended >= 2, null, { polling: 100, timeout: 20000 });
      await new Promise((resolve) => { setTimeout(resolve, 1500); });
      assert.ok(inner.seen.some((r) => r.path === '/shared.js'), 'the shared worker ran');
      assert.deepEqual(secret.seen.map((r) => r.path), []);
      assert.deepEqual([...new Set(touched)], [PUBLIC]);
      assert.equal(packets.length, 0, 'no call goes around the door');
      await stage.close();
    } finally { await guarded.close(); await inner.close(); await secret.close(); udp.close(); }
  });

  test('a proxy that the computer needs is used behind the door', async () => {
    const seen = [];
    const outer = await openDoor(gate(), { env: {}, dial: (port, address) => { seen.push(address); return connect(server.port, '127.0.0.1'); } });
    const env = { HTTP_PROXY: `http://me:word@127.0.0.1:${outer.port}`, HTTPS_PROXY: `127.0.0.1:${outer.port}`, NO_PROXY: 'example.org, .corp' };
    assert.equal(upstreamFor('public.test', true, env).port, outer.port);
    assert.match(upstreamFor('public.test', false, env).headers['proxy-authorization'], /^Basic /);
    assert.equal(upstreamFor('www.example.org', true, env), null);
    assert.equal(upstreamFor('git.corp', true, env), null);
    const inside = await openDoor(gate(), { env });
    const answer = (text) => new Promise((resolve, reject) => {
      const socket = connect(inside.port, '127.0.0.1', () => socket.write(text)); let all = '';
      socket.on('data', (data) => { all += data; if (all.includes('Connection established') && !all.includes('Second')) socket.write('GET /second HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n'); });
      socket.on('close', () => resolve(all)); socket.on('error', reject);
    });
    try {
      assert.match(await answer('GET http://public.test/second HTTP/1.1\r\nhost: public.test\r\nconnection: close\r\n\r\n'), /Second page/);
      assert.match(await answer('CONNECT public.test:443 HTTP/1.1\r\nhost: public.test:443\r\n\r\n'), /200 Connection established[^]*Second page/);
      assert.match(await answer('CONNECT 127.0.0.1:443 HTTP/1.1\r\nhost: x\r\n\r\n'), /^HTTP\/1.1 403/);
      assert.deepEqual([...new Set(seen)], [PUBLIC]);
    } finally { inside.close(); outer.close(); }
  });
});

describe('the output folder', () => {
  test('a folder with other files in it is not touched', async (t) => {
    const home = scratch(t); const out = join(home, 'mine');
    mkdirSync(out); writeFileSync(join(out, 'letter.txt'), 'important');
    const { code, stderr } = await ns(['shoot', writePlan(home, plan()), '--local', '--i-may-film-this', '--out', out]);
    assert.equal(code, 4);
    assert.match(stderr, /other files/);
    assert.match((await ns(['shoot', writePlan(home, plan()), '--local', '--i-may-film-this', '--out', join(out, 'letter.txt')])).stderr, /is a file, not a folder/);
    assert.equal(readFileSync(join(out, 'letter.txt'), 'utf8'), 'important');
    assert.ok(!existsSync(join(out, '.now-showing')));
  });
  test('paths that lead out of it are refused', (t) => {
    const out = new Output(join(scratch(t), 'out')).open();
    for (const path of ['../x', 'a/../../x', '/etc/x']) assert.throws(() => out.write(path, 'x'), /outside/);
    assert.throws(() => out.remove('.'), /whole output folder/);
  });
  test('a link inside it does not lead out, even when its target does not exist yet', (t) => {
    const home = scratch(t);
    const out = new Output(join(home, 'out')).open();
    symlinkSync(join(home, 'elsewhere'), join(out.root, 'link'), 'junction');
    assert.throws(() => out.write('link/x', 'x'), /leads out/);
    mkdirSync(join(home, 'elsewhere'));
    assert.throws(() => out.write('link/x', 'x'), /leads out/);
    assert.throws(() => out.remove('link/x'), /leads out/);
  });
});
