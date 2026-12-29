import { lookup } from 'node:dns';
import { createServer, request } from 'node:http';
import { type AddressInfo, connect, isIP, type LookupFunction } from 'node:net';

/**
 * What the browser goes through, so that no page reaches this computer or the network it is on. It
 * checks the very address that it connects to, so a name cannot change in between.
 */
export async function publicWeb(allowed: (address: string) => boolean) {
  const resolve: LookupFunction = (host, options, done) => {
    lookup(host, { ...options, all: true }, (error, found) => {
      const first = found?.[0];
      if (error || !first || !found.every(({ address }) => allowed(address))) {
        return done(error ?? new Error('That address is not on the web.'), '');
      }
      if (options.all) return done(null, found);
      done(null, first.address, first.family);
    });
  };
  const fits = (host: string) => isIP(host) === 0 || allowed(host);
  const bare = (host: string) => host.replace(/^\[|\]$/g, '');

  const server = createServer((from, to) => {
    const refuse = () => void (to.headersSent ? to.destroy() : to.writeHead(502).end());
    let url: URL;
    try {
      url = new URL(from.url ?? '');
    } catch {
      return refuse();
    }
    if (url.protocol !== 'http:' || !fits(bare(url.hostname))) return refuse();
    const { 'proxy-connection': _, ...headers } = from.headers;
    const out = request(url, { method: from.method, headers, lookup: resolve, agent: false });
    out.on('response', (answer) => {
      to.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.on('error', refuse).pipe(to);
    });
    out.on('error', refuse);
    to.on('close', () => out.destroy());
    from.pipe(out);
  });
  server.on('connect', (from, socket, head) => {
    const [, host = '', port = ''] = /^(.+):(\d+)$/.exec(from.url ?? '') ?? [];
    socket.on('error', () => {});
    if (!host || !fits(bare(host))) return socket.end('HTTP/1.1 502 Refused\r\n\r\n');
    const out = connect({ host: bare(host), port: Number(port), lookup: resolve });
    out.on('connect', () => {
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      out.write(head);
      out.pipe(socket).pipe(out);
    });
    out.on('error', () => socket.destroy());
    out.on('close', () => socket.destroy());
    socket.on('close', () => out.destroy());
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
