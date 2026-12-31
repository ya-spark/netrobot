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

test('a tool in Python is tried, and then deployed to the gateway it was opened from', async () => {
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
      ({ customTool }: { customTool?: string }) => customTool === 'add',
    );
  expect(await mine()).toBeUndefined();

  const gateways = async () => (await call('GET', '/api/gateways')).value;
  const { id: second } = (await call('PUT', '/api/gateways', { name: 'Second', tools: [] })).value;
  expect((await call('POST', `${path}/deploy?gatewayId=${second}`)).value).toEqual({});
  const found = await mine();
  expect(found.tools).toEqual([{ name: 'add', description: 'Adds two numbers.', effect: 'read' }]);
  // Only the gateway it was deployed from has it.
  const [first, other] = await gateways();
  expect(first.tools).not.toContainEqual({ pluginId: found.id });
  expect(other.tools).toEqual([{ pluginId: found.id }]);
  const check = (id: string) => call('POST', `/api/servers/${found.id}/check?gatewayId=${id}`);
  expect((await check(second)).value).toEqual({ tools: 1 });
  expect((await check(first.id)).value.message).toContain('Switch it on');

  // Switched off, it stays off when it is deployed again, also after a restart.
  await call('PUT', '/api/gateways', { id: second, name: 'Second', tools: [] });
  await server.stop();
  server = await start();
  await signIn();
  await call('POST', `${path}/deploy?gatewayId=${second}`);
  expect((await gateways())[1].tools).toEqual([]);
  expect((await mine()).tools).toHaveLength(1);
  await call('POST', `${path}/withdraw`);
  expect((await mine()).tools).toEqual([]);
  await call('DELETE', path);
  expect(await mine()).toBeUndefined();
});

test('what had all tools in Python at once has each of them after an update', async () => {
  const code = 'def run():\n    """Says yes."""\n    return "yes"\n';
  for (const name of ['one', 'two']) {
    await call('PUT', `/api/python-tools/${name}`, { code, effect: 'read' });
    await call('POST', `/api/python-tools/${name}/deploy`);
  }
  // As an older version left it.
  const [one, two] = (await call('GET', '/api/python-tools')).value.tools.filter(
    ({ name }: { name: string }) => name !== 'read_website',
  );
  await call('DELETE', `/api/servers/${one.serverId}`);
  await call('DELETE', `/api/servers/${two.serverId}`);
  const folder = join(root, 'data', 'plugin-data', 'python-tools');
  const args = [join(folder, 'server.mjs'), folder];
  const { id } = (await call('POST', '/api/servers', { name: 'My tools', command: 'node', args }))
    .value;
  const [main] = (await call('GET', '/api/gateways')).value;
  const tools = [...main.tools, { pluginId: id }];
  await call('PUT', '/api/gateways', { id: main.id, name: main.name, tools });
  await server.stop();
  server = await start();
  await signIn();

  const custom = (await call('GET', '/api/servers')).value.filter(
    ({ customTool }: { customTool?: string }) => customTool === 'one' || customTool === 'two',
  );
  expect(custom.map(({ customTool }: { customTool: string }) => customTool)).toEqual([
    'one',
    'two',
  ]);
  expect(custom[0].tools).toMatchObject([{ name: 'one', effect: 'read' }]);
  expect((await call('GET', '/api/gateways')).value[0].tools).toEqual([
    ...main.tools,
    ...custom.map(({ id }: { id: string }) => ({ pluginId: id })),
  ]);
  const servers = (await call('GET', '/api/servers')).value;
  expect(servers.some(({ name }: { name: string }) => name === 'My tools')).toBe(false);
});

test('a tool that reads websites is there from the start, until it is deleted', async () => {
  const custom = async () =>
    (await call('GET', '/api/servers')).value.find(
      ({ customTool }: { customTool?: string }) => customTool === 'read_website',
    );
  const found = await custom();
  expect(found.tools).toMatchObject([{ name: 'read_website', effect: 'read' }]);
  const [main] = (await call('GET', '/api/gateways')).value;
  expect(main.tools).toContainEqual({ pluginId: found.id });
  const input = { url: 'http://127.0.0.1/' };
  const [{ code }] = (await call('GET', '/api/python-tools')).value.tools.filter(
    ({ name }: { name: string }) => name === 'read_website',
  );
  const { problem } = (await call('POST', '/api/python-tools/read_website/test', { code, input }))
    .value;
  expect(problem).toContain('not on the public internet');

  await call('DELETE', '/api/python-tools/read_website');
  await server.stop();
  server = await start();
  await signIn();
  expect(await custom()).toBeUndefined();
});
