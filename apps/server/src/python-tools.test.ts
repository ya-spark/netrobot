import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startServer } from './index.js';

let root: string;
let server: Awaited<ReturnType<typeof startServer>>;
let session = '';

const start = () => {
  const bundled = fileURLToPath(
    new URL('../../../packages/core/test-plugins/good', import.meta.url),
  );
  return startServer({ port: 0, data: join(root, 'data'), bundled });
};
async function call(method: string, path: string, body?: object) {
  const answer = await fetch(new URL(path, server.url), {
    method,
    headers: { cookie: session, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  session = answer.headers.get('set-cookie')?.split(';')[0] ?? session;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: answer.status, value: (await answer.json()) as any };
}

/** The accounts of this test are forgotten when it stops. */
const signIn = async () => {
  await call('POST', '/api/auth/sign-in', { password: 'open sesame' });
  await call('POST', '/api/auth/password', { password: 'my own password' });
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-python-'));
  server = await start();
  await signIn();
});
afterAll(async () => {
  await server?.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

test('a tool in Python is tried, and then deployed to the default gateway', async () => {
  const path = '/api/python-tools/add';
  const code = 'def run(a: int, b: int):\n    """Adds two numbers."""\n    return a + b\n';
  expect((await call('POST', `${path}/test`, { code, input: { a: 1, b: 2 } })).value.value).toBe(3);
  expect((await call('PUT', path, { code, effect: 'read', isNew: true })).status).toBe(200);
  expect((await call('PUT', path, { code, effect: 'read', isNew: true })).value.message).toContain(
    'already a tool',
  );
  expect((await call('PUT', '/api/python-tools/Bad-name', { code, effect: 'read' })).status).toBe(
    400,
  );
  const mine = async () =>
    (await call('GET', '/api/servers')).value.find(
      ({ name }: { name: string }) => name === 'My tools',
    );
  expect(await mine()).toBeUndefined();

  expect((await call('POST', `${path}/deploy`)).value).toEqual({});
  const found = await mine();
  expect(found.tools).toEqual([{ name: 'add', description: 'Adds two numbers.', effect: 'read' }]);
  const gateways = (await call('GET', '/api/gateways')).value;
  expect(gateways[0]).toMatchObject({ isDefault: true });
  expect(gateways[0].tools).toContainEqual({ pluginId: found.id });

  // Deploying again uses the same server, also after a restart.
  await server.stop();
  server = await start();
  await signIn();
  await call('POST', `${path}/deploy`);
  expect((await call('GET', '/api/gateways')).value[0].tools).toEqual(gateways[0].tools);
  expect((await mine()).tools).toHaveLength(1);
  await call('POST', `${path}/withdraw`);
  expect((await mine()).tools).toEqual([]);
});
