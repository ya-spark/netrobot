import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startServer } from './index.js';

let root: string;
let google: Server;
let asked: URLSearchParams[];
let server: Awaited<ReturnType<typeof startServer>>;
let port: number;
let session = '';

beforeAll(async () => {
  asked = [];
  // A stand-in for Google. It refuses the code "bad".
  google = createServer((incoming, response) => {
    let body = '';
    incoming.on('data', (part) => (body += part));
    incoming.on('end', () => {
      const fields = new URLSearchParams(body);
      asked.push(fields);
      response.statusCode = fields.get('code') === 'bad' ? 400 : 200;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }));
    });
  });
  await new Promise<void>((done) => google.listen(0, '127.0.0.1', done));

  root = await mkdtemp(join(tmpdir(), 'netrobot-google-'));
  const bundled = join(root, 'plugins');
  const from = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
  await cp(from('packages/core/test-plugins/good'), bundled, { recursive: true });
  // So that the copies still find the SDK.
  await symlink(from('node_modules'), join(root, 'node_modules'), 'junction');
  await cp(from('plugins/tools/gmail'), join(bundled, 'tools/gmail'), { recursive: true });
  const file = join(bundled, 'tools/gmail/netro.plugin.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  const at = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
  manifest.signIn.oauth.tokenUrl = `${at}/token`;
  manifest.signIn.oauth.revokeUrl = `${at}/revoke`;
  await writeFile(file, JSON.stringify(manifest));

  server = await startServer({ port: 0, data: join(root, 'data'), bundled });
  port = Number(new URL(server.url).port);
  await call('POST', '/api/auth/sign-in', { password: 'open sesame' });
  await call('POST', '/api/auth/password', { password: 'my own password' });
});
afterAll(async () => {
  await server?.stop();
  google.close();
  await rm(root, { recursive: true, maxRetries: 5 });
});

/** As a browser that has the page open under `name`. A redirect is not followed. */
function call(method: string, path: string, body?: object, name = '127.0.0.1', cookie = true) {
  return new Promise<{ status: number; to?: string; body: string }>((done, failed) => {
    const headers = {
      host: `${name}:${port}`,
      ...(cookie && { cookie: session }),
      ...(body && { 'content-type': 'application/json' }),
    };
    const sent = request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
      const set = response.headers['set-cookie']?.[0];
      if (set) session = set.split(';')[0]!;
      let text = '';
      response.on('data', (part) => (text += part));
      response.on('end', () => {
        const to = response.headers.location;
        done({ status: response.statusCode!, ...(to && { to }), body: text });
      });
    });
    sent.on('error', failed);
    sent.end(body && JSON.stringify(body));
  });
}

/** Starts a sign-in, and gives what Google is told. */
async function start(name?: string) {
  const { body } = await call('POST', '/api/servers/gmail/sign-in', undefined, name);
  return new URL((JSON.parse(body) as { url: string }).url).searchParams;
}
/** Google sends the browser back, which does not bring the cookie. */
const back = (query: Record<string, string>, name?: string) =>
  call('GET', `/api/oauth/callback?${new URLSearchParams(query)}`, undefined, name, false);

const gmail = async () => {
  const servers = JSON.parse((await call('GET', '/api/servers')).body) as {
    id: string;
    signIn?: { connected: boolean };
  }[];
  return servers.find(({ id }) => id === 'gmail')!.signIn!;
};

test('a sign-in that does not work says so on the Gateways screen', async () => {
  const installed = { client_id: 'me', client_secret: 'mine' };
  await call('PUT', '/api/servers/gmail/key', { file: JSON.stringify({ installed }) });

  const refused = await back({ state: (await start()).get('state')!, error: 'access_denied' });
  expect(refused).toMatchObject({ status: 302, to: '/#/gateways/sign-in-refused' });
  const bad = await back({ state: (await start()).get('state')!, code: 'bad' });
  expect(bad).toMatchObject({ status: 302, to: '/#/gateways/sign-in-failed' });
  const guessed = await back({ state: 'guess', code: 'good' });
  expect(guessed).toMatchObject({ status: 302, to: '/#/gateways/sign-in-failed' });
  expect(await gmail()).toMatchObject({ connected: false });
});

// A Windows browser reaches NetroBot in WSL as "localhost", so Google must send it back there.
test.each(['localhost', '127.0.0.1'])('Google sends the browser back to %s', async (name) => {
  const told = await start(name);
  expect(told.get('redirect_uri')).toBe(`http://${name}:${port}/api/oauth/callback`);
  const done = await back({ state: told.get('state')!, code: 'good' }, name);
  expect(done).toMatchObject({ status: 302, to: '/#/gateways' });
  expect(asked.at(-1)!.get('redirect_uri')).toBe(told.get('redirect_uri'));
  expect(await gmail()).toMatchObject({ connected: true });
  const saved = await call('GET', '/api/servers/gmail/saved');
  expect(JSON.parse(saved.body)).toEqual({ chats: [], memories: [] });
  await call('POST', '/api/servers/gmail/disconnect', { forget: true });
  expect(await gmail()).toMatchObject({ connected: false });
});

test('sign-ins cannot be started without end', async () => {
  const tries = Array.from({ length: 21 }, () => call('POST', '/api/servers/gmail/sign-in'));
  const answers = (await Promise.all(tries)).map(({ status }) => status);
  expect(answers).toContain(429);
  // Nothing else is held back.
  expect((await call('GET', '/api/gateways')).status).toBe(200);
});
