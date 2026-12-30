// Which addresses may be opened. Used for the first address, for every redirect and for every
// request the page makes, so a public page cannot lead the browser into a private network.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { NsError, EXIT } from './errors.mjs';

const privateRanges = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) privateRanges.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96],
]) privateRanges.addSubnet(address, prefix, 'ipv6');

export function isPrivateIp(address) {
  const kind = isIP(address);
  if (!kind) return false;
  if (kind === 4) return privateRanges.check(address, 'ipv4');
  // IPv4 written as IPv6 (::ffff:10.0.0.1), which URL turns into ::ffff:a00:1
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(address);
  if (mapped) {
    const v4 = mapped[1] || [mapped[2], mapped[3]].flatMap((part) => {
      const n = parseInt(part, 16);
      return [n >> 8, n & 255];
    }).join('.');
    return privateRanges.check(v4, 'ipv4');
  }
  return privateRanges.check(address, 'ipv6');
}

export const bare = (host) => host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
const isLocalName = (host) => host === 'localhost' || /\.(localhost|local|internal|lan|home|home\.arpa)$/.test(host);

export function parseAddress(text) {
  let url;
  try { if (!/^[a-z][a-z0-9+.-]*:\/\/|^(file|data|about|javascript|blob):/i.test(text)) throw new Error('no scheme'); url = new URL(text); } catch {
    throw new NsError(`"${text}" is not a complete web address.`, {
      next: 'Write it out with http:// or https://, for example https://example.com', exit: EXIT.usage,
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NsError(`Only http and https addresses can be filmed, not "${url.protocol}".`, {
      next: 'To film a local folder, serve it on localhost and add --local.', exit: EXIT.refused,
    });
  }
  if (url.username || url.password) {
    throw new NsError('The address contains a user name or password.', {
      next: 'Remove it. Pages behind a login are not supported.', exit: EXIT.refused,
    });
  }
  return url;
}

export function createGate({ local = false, find = (host) => lookup(host, { all: true }) } = {}) {
  const verdicts = new Map();
  const judge = async (host) => {
    if (local) return { verdict: 'public' };
    if (isLocalName(host) || isPrivateIp(host)) return { verdict: 'private' };
    if (isIP(host)) return { verdict: 'public', address: host };
    try {
      const found = await find(host);
      if (found.some((entry) => isPrivateIp(entry.address))) return { verdict: 'private' };
      return { verdict: 'public', address: (found.find((entry) => entry.family === 4) ?? found[0]).address };
    } catch {
      return { verdict: 'unknown' };   // no such name here; behind a proxy the proxy may still know it
    }
  };
  // Every name is looked up once and keeps that answer for the whole run.
  const look = (host) => {
    const key = bare(host);
    if (!verdicts.has(key)) verdicts.set(key, judge(key));
    return verdicts.get(key);
  };
  return {
    local,
    look,
    async allows(url) { return (await look(new URL(url).hostname)).verdict !== 'private'; },
    async assert(url) {
      if (await this.allows(url)) return;
      throw new NsError(`${new URL(url).host} is on this computer or in a private network.`, {
        next: 'If that is what you want to film, add --local.', exit: EXIT.refused,
      });
    },
  };
}

// "www." is the same site; every other host is a foreign one.
export const siteOf = (url) => {
  const { hostname, port } = new URL(url);
  return hostname.replace(/^www\./, '') + (port ? `:${port}` : '');
};
export const sameSite = (a, b) => siteOf(a) === siteOf(b);
