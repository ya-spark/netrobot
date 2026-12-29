import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { isPublic } from '@netro-runtime/plugin-sdk/web';
import { expect, test } from 'vitest';
import { publicWeb } from './public-web.js';

/** The first line that comes back for something written to the proxy as it is. */
function ask(proxy: string, words: string): Promise<string> {
  return new Promise((done, fail) => {
    const socket = connect(Number(new URL(proxy).port), '127.0.0.1');
    let answer = '';
    socket.on('data', (part) => (answer += String(part)));
    socket.on('close', () => done(answer.split('\r\n')[0]!));
    socket.on('error', fail);
    socket.write(`${words} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`);
  });
}

test('no way of writing an address leads to this computer or its network', async () => {
  let reached = 0;
  const server = createServer((_, response) => {
    reached++;
    response.end('inside');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const hosts = [
    '127.0.0.1',
    'localhost',
    'localhost.',
    '2130706433',
    '0x7f000001',
    '127.1',
    '0.0.0.0',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '169.254.169.254',
  ];
  const closed = await publicWeb(isPublic);
  for (const host of hosts) {
    const got = [
      await ask(closed.address, `GET http://${host}:${port}/`),
      await ask(closed.address, `CONNECT ${host}:${port}`),
    ];
    // Refused in words, or just closed.
    for (const line of got) expect(line, host).toMatch(/^(HTTP\/1\.1 502 .*)?$/);
  }
  expect(reached).toBe(0);

  // The same way is open to what is allowed, so it was the check that refused.
  const open = await publicWeb((address) => address === '127.0.0.1');
  expect(await ask(open.address, `GET http://127.0.0.1:${port}/`)).toContain('200');
  expect(reached).toBe(1);
  closed.close();
  open.close();
  server.close();
});
