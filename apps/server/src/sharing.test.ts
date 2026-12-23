import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createServer } from './index.js';
import { addresses, isPrivate, Sharing } from './sharing.js';
import { isShared } from './recovery.js';

test('only home networks count as private', () => {
  for (const ip of ['192.168.1.4', '10.0.0.2', '172.20.1.1', '::ffff:192.168.0.9', 'fe80::1']) {
    expect(isPrivate(ip)).toBe(true);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:db8::1']) {
    expect(isPrivate(ip)).toBe(false);
  }
});

test.runIf(addresses().length > 0)('another device is let in only while it is on', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'netrobot-'));
  const server = createServer({ webRoot: folder });
  server.get('/who', (asked) => ({ shared: isShared(asked) }));
  await server.listen({ port: 0 });
  const sharing = new Sharing(server, folder, 0);
  expect(sharing.links()).toEqual([]);
  await sharing.set(true);
  const [link] = sharing.links();
  const ask = (headers: Record<string, string> = {}) =>
    new Promise<string>((done, failed) => {
      request(`${link}/who`, { rejectUnauthorized: false, headers }, (reply) => {
        let text = '';
        reply.on('data', (part) => (text += String(part)));
        reply.on('end', () => done(text));
      })
        .on('error', failed)
        .end();
    });
  expect(await ask()).toBe('{"shared":true}');
  expect(await ask({ host: 'elsewhere.example' })).toBe('{"shared":false}');
  expect(await ask({ origin: 'https://elsewhere.example' })).toBe('{"shared":false}');
  await sharing.set(false);
  await expect(ask()).rejects.toThrow();
  await server.close();
  await rm(folder, { recursive: true, maxRetries: 5 });
});
