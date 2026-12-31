import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { startServer } from './index.js';

let data: string;
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  vi.stubEnv('NETROBOT_PUBLIC_URL', 'https://example.com/netrobot');
  data = await mkdtemp(join(tmpdir(), 'netrobot-public-'));
  const bundled = fileURLToPath(
    new URL('../../../packages/core/test-plugins/good', import.meta.url),
  );
  server = await startServer({ port: 0, data, bundled });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await server?.stop();
  await rm(data, { recursive: true, maxRetries: 5 });
});

/** What a proxy on this computer passes on. */
const proxied = { host: 'example.com', 'x-forwarded-proto': 'https', 'x-forwarded-for': '1.2.3.4' };

function ask(path: string, headers: Record<string, string>, body?: object) {
  return new Promise<{ status: number; cookie: string }>((done, failed) => {
    const sent = request(
      `${server.url}${path}`,
      {
        method: body ? 'POST' : 'GET',
        headers: { ...headers, ...(body && { 'content-type': 'application/json' }) },
      },
      (reply) => {
        reply.resume();
        const cookie = reply.headers['set-cookie']?.[0] ?? '';
        reply.on('end', () => done({ status: reply.statusCode!, cookie }));
      },
    );
    sent.on('error', failed);
    sent.end(body && JSON.stringify(body));
  });
}

const signIn = (headers: Record<string, string>, password: string) =>
  ask('/api/auth/sign-in', headers, { password });

test('the public address refuses until the password is chosen on this computer', async () => {
  const early = await signIn(proxied, 'open sesame');
  expect(early).toMatchObject({ status: 403, cookie: '' });
  const { cookie } = await signIn({}, 'open sesame');
  const session = cookie.split(';')[0]!;
  await ask('/api/auth/password', { cookie: session }, { password: 'my own password' });
  expect((await ask('/api/auth', proxied)).status).toBe(200);
});

test('the cookie of the public address is for its path and HTTPS only', async () => {
  const { status, cookie } = await signIn(proxied, 'my own password');
  expect(status).toBe(200);
  expect(cookie).toContain('Path=/netrobot/;');
  expect(cookie).toContain('Secure');
  const session = cookie.split(';')[0]!;
  expect((await ask('/api/state', { ...proxied, cookie: session })).status).toBe(200);
});

test.each([
  ['another name', { ...proxied, host: 'evil.example' }],
  ['no HTTPS', { ...proxied, 'x-forwarded-proto': 'http' }],
  ['another website', { ...proxied, origin: 'https://evil.example' }],
])('%s is refused', async (_why, headers) => {
  expect((await ask('/api/auth', headers)).status).toBe(403);
});

test('the recovery page stays on this computer', async () => {
  expect((await ask('/recovery', proxied)).status).toBe(403);
});

/** Another NetroBot, with the sign-in that it comes with. */
async function withOwn(work: () => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), 'netrobot-public-'));
  const plugins = fileURLToPath(new URL('../../../plugins', import.meta.url));
  const main = server;
  server = await startServer({ port: 0, data: folder, bundled: plugins });
  try {
    await work();
  } finally {
    await server.stop();
    server = main;
    await rm(folder, { recursive: true, maxRetries: 5 });
  }
}

test('the standard password works only on this computer', () =>
  withOwn(async () => {
    expect(await signIn(proxied, 'netro')).toMatchObject({ status: 403, cookie: '' });
    expect(await signIn({}, 'netro')).toMatchObject({ status: 200 });
  }));

test('the password that the server was set up with works from outside', async () => {
  vi.stubEnv('NETRO_PASSWORD', 'short');
  await expect(startServer({ port: 0, data })).rejects.toThrow('NETRO_PASSWORD');
  vi.stubEnv('NETRO_PASSWORD', 'from the server');
  await withOwn(async () => {
    expect((await signIn(proxied, 'netro')).status).toBe(401);
    expect((await signIn(proxied, 'from the server')).status).toBe(200);
  });
});
