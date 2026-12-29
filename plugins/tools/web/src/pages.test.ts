import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { isPublic } from '@netro-runtime/plugin-sdk/web';
import { readPage } from './pages.js';
import { searchWeb } from './search.js';

test('knows the public web from your own computer and network', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) {
    expect(isPublic(address), address).toBe(true);
  }
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '0.0.0.0',
    '100.100.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
  ]) {
    expect(isPublic(address), address).toBe(false);
  }
});

test('refuses your own network, by number, by name and by redirect', async () => {
  for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'http://localhost/', 'file:///etc']) {
    await expect(readPage(url)).rejects.toThrow(/network|web pages/);
  }
  const server = createServer((request, response) => {
    if (request.url === '/away') {
      response.writeHead(302, { location: 'http://10.0.0.1/' }).end();
    } else if (request.url === '/feed') {
      response.setHeader('content-type', 'application/rss+xml');
      response.end('<rss><title>News</title></rss>');
    } else {
      response.setHeader('content-type', 'text/html');
      response.end('<style>p{}</style><p>Fish &amp; chips</p><script>steal()</script>');
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Only for this test is this computer let in.
  const allowed = (ip: string) => ip === '127.0.0.1';
  await expect(readPage(address, { allowed })).resolves.toMatchObject({ text: 'Fish & chips' });
  await expect(readPage(`${address}/feed`, { allowed })).resolves.toMatchObject({
    text: '<rss><title>News</title></rss>',
  });
  await expect(readPage(`${address}/away`, { allowed })).rejects.toThrow('network');
  server.close();
});

test('searching says plainly when there is no key, and gives links', async () => {
  await expect(searchWeb('x', undefined)).rejects.toThrow('needs a key');
  const request = async () =>
    new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://a.b', content: 'C' }] }));
  await expect(searchWeb('x', 'k', request)).resolves.toEqual([
    { title: 'T', url: 'https://a.b', text: 'C' },
  ]);
});
