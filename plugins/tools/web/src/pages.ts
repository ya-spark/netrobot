import { lookup as resolve } from 'node:dns';
import { request as http, type IncomingMessage } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** Addresses that are this computer, a home or office network, or otherwise not the public web. */
const inside = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  inside.addSubnet(address, bits, 'ipv4');
}

/** For version 6 it is simpler to say what is public: only this range, less the ways into it. */
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const relays = new BlockList();
relays.addSubnet('2001::', 32, 'ipv6');
relays.addSubnet('2002::', 16, 'ipv6');

export function isPublic(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !inside.check(address, 'ipv4');
  if (family !== 6) return false;
  return global6.check(address, 'ipv6') && !relays.check(address, 'ipv6');
}

const refused = () => new Error('That address is on your own computer or network, not the web.');

/** Checks the very address that is connected to, so that a name cannot change in between. */
const guarded =
  (allowed: (address: string) => boolean): LookupFunction =>
  (host, options, done) => {
    resolve(host, { ...options, all: true }, (error, found) => {
      if (error) return done(error, '');
      const first = found[0];
      if (!first || !found.every(({ address }) => allowed(address))) return done(refused(), '');
      if (options.all) return done(null, found);
      done(null, first.address, first.family);
    });
  };

const largest = 2 * 1024 * 1024;

function get(url: URL, allowed: (address: string) => boolean): Promise<IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !allowed(host)) return Promise.reject(refused());
  return new Promise((done, fail) => {
    const send = url.protocol === 'https:' ? https : http;
    send(url, {
      lookup: guarded(allowed),
      agent: false,
      signal: AbortSignal.timeout(20_000),
      headers: { 'user-agent': 'NetroBot', accept: 'text/html,text/plain,application/json' },
    })
      .on('response', done)
      .on('error', fail)
      .end();
  });
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** The words of a page, without its code and layout. */
export function textOf(html: string): string {
  return html
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?(p|div|br|li|h[1-6]|tr|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== '#') return entities[name.toLowerCase()] ?? whole;
      const code = Number(name[1]?.toLowerCase() === 'x' ? `0${name.slice(1)}` : name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n[\n ]*/g, '\n')
    .trim();
}

export async function readPage(
  address: string,
  { allowed = isPublic, characters = 20_000 } = {},
): Promise<{ url: string; text: string }> {
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Only web pages can be read.');
    }
    const response = await get(url, allowed);
    const { statusCode = 0, headers } = response;
    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      response.destroy();
      url = new URL(headers.location, url);
      continue;
    }
    const type = headers['content-type'] ?? '';
    if (statusCode !== 200 || !/^(text\/|application\/(json|xhtml|xml))/.test(type)) {
      response.destroy();
      throw new Error(
        statusCode !== 200
          ? `The page answered with an error (${statusCode}).`
          : 'That is not a page of text.',
      );
    }
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of response) {
      parts.push(part as Buffer);
      size += (part as Buffer).length;
      if (size >= largest) break;
    }
    const body = Buffer.concat(parts).toString('utf8');
    const text = type.includes('html') ? textOf(body) : body;
    return { url: url.href, text: text.slice(0, characters) };
  }
  throw new Error('The page sent the reader round in circles.');
}
