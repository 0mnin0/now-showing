// The one door to the network. Chrome sends everything through this small proxy on this computer:
// pages, frames, workers, WebSockets, prefetches. It looks a name up once, refuses private
// addresses, and connects to exactly the address it has checked. Behind a proxy of the network that
// proxy looks names up again by itself, so there a private name unknown to this computer gets through.
import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { bare } from './net.mjs';

// A proxy the computer itself needs (HTTPS_PROXY and friends) stays in use behind the door.
export function upstreamFor(host, secure, env = process.env) {
  const setting = (name) => env[name.toLowerCase()] || env[name];
  const address = setting(secure ? 'HTTPS_PROXY' : 'HTTP_PROXY') || setting('ALL_PROXY');
  if (!address) return null;
  const direct = (setting('NO_PROXY') || '').split(',').map((entry) => entry.trim().replace(/^\*?\./, '').toLowerCase()).filter(Boolean);
  if (direct.some((entry) => entry === '*' || host === entry || host.endsWith(`.${entry}`))) return null;
  let url;
  try { url = new URL(/^\w+:\/\//.test(address) ? address : `http://${address}`); } catch { return null; }
  if (url.protocol !== 'http:') return null;
  const user = url.username && `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`;
  return { host: bare(url.hostname), port: Number(url.port) || 80, headers: user ? { 'proxy-authorization': user } : {} };
}

export async function openDoor(gate, { dial = connect, env = process.env } = {}) {
  const sockets = new Set();
  const keep = (socket) => { sockets.add(socket); socket.on('error', () => socket.destroy()); socket.once('close', () => sockets.delete(socket)); return socket; };

  // Where to connect for a host, or null when it must not be reached.
  const route = async (hostname, secure) => {
    const host = bare(hostname);
    const { verdict, address } = await gate.look(host);
    if (verdict === 'private') return null;
    const upstream = upstreamFor(host, secure, env);
    if (upstream) return { upstream };
    return address ? { address } : null;
  };

  const server = createServer(async (request, response) => {
    const refuse = (status) => { if (!response.headersSent) response.writeHead(status, { 'content-length': 0 }); response.end(); };
    let target;
    try { target = new URL(request.url); } catch { refuse(400); return; }
    if (target.protocol !== 'http:') { refuse(400); return; }
    const way = await route(target.hostname, false);
    if (!way) { refuse(403); return; }
    const { 'proxy-connection': _, 'proxy-authorization': __, ...headers } = request.headers;
    const options = way.upstream
      ? { createConnection: () => keep(dial(way.upstream.port, way.upstream.host)), path: request.url, headers: { ...headers, ...way.upstream.headers } }
      : { createConnection: () => keep(dial(Number(target.port) || 80, way.address)), path: target.pathname + target.search, headers };
    const onward = httpRequest({ method: request.method, ...options }, (answer) => {
      response.writeHead(answer.statusCode, answer.rawHeaders);
      answer.pipe(response);
      answer.on('error', () => response.destroy());
    });
    onward.on('error', () => refuse(502));
    response.on('close', () => onward.destroy());
    request.pipe(onward);
  });

  server.on('connect', async (request, client, head) => {
    keep(client);
    const refuse = (status) => client.end(`HTTP/1.1 ${status}\r\ncontent-length: 0\r\n\r\n`);
    const [, host, port] = /^(.+):(\d+)$/.exec(request.url) ?? [];
    if (!host) { refuse('400 Bad Request'); return; }
    const way = await route(host, true);
    if (!way) { refuse('403 Forbidden'); return; }
    const join = (onward, first) => {
      if (first?.length) client.write(first);
      if (head.length) onward.write(head);
      onward.pipe(client); client.pipe(onward);
      onward.once('close', () => client.destroy()); client.once('close', () => onward.destroy());
    };
    if (!way.upstream) {
      const onward = keep(dial(Number(port), way.address));
      let open = false;
      onward.once('connect', () => { open = true; client.write('HTTP/1.1 200 Connection established\r\n\r\n'); join(onward); });
      onward.once('error', () => { if (!open) refuse('502 Bad Gateway'); });
      return;
    }
    const onward = httpRequest({
      method: 'CONNECT', path: request.url, headers: { host: request.url, ...way.upstream.headers },
      createConnection: () => keep(dial(way.upstream.port, way.upstream.host)),
    });
    onward.once('connect', (answer, socket, first) => {
      if (answer.statusCode !== 200) { socket.destroy(); refuse(`${answer.statusCode} ${answer.statusMessage}`); return; }
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      join(socket, first);
    });
    onward.once('response', (answer) => { answer.resume(); refuse(`${answer.statusCode} ${answer.statusMessage}`); });
    onward.once('error', () => refuse('502 Bad Gateway'));
    onward.end();
  });
  server.on('clientError', (error, socket) => socket.destroy());
  server.on('connection', keep);

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  server.unref();
  return { port: server.address().port, close() { server.close(); for (const socket of sockets) socket.destroy(); } };
}
