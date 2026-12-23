import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { newRecoveryCode, startServer } from './index.js';
import { isLocal } from './recovery.js';

const bundled = fileURLToPath(new URL('../../../packages/core/test-plugins/good', import.meta.url));
let data: string;
let server: Awaited<ReturnType<typeof startServer>> | undefined;

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'netrobot-'));
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  await rm(data, { recursive: true, maxRetries: 5 });
});

const start = async () => {
  server = await startServer({ port: 0, webRoot: data, data, bundled });
  return server.url;
};
const ask = (url: string, what: string, code: string) =>
  fetch(`${url}/api/recovery/${what}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });

/** A plugin the owner added, which breaks as soon as it starts. */
async function addBroken(type: string) {
  const folder = join(data, 'plugins', type, `broken-${type}`);
  await mkdir(folder, { recursive: true });
  const manifest = {
    id: `broken-${type}`,
    type,
    name: `Broken ${type}`,
    description: 'x',
    author: { name: 'x' },
    version: '1.0.0',
    netrobot: '*',
    interface: 1,
    permissions: {},
    dataVersion: 1,
    entry: type === 'tools' ? { mcp: { command: 'no-such-program' } } : './index.mjs',
  };
  await writeFile(join(folder, 'netrobot.plugin.json'), JSON.stringify(manifest));
  await writeFile(join(folder, 'index.mjs'), 'process.exit(1);');
}

test('brings back the originals when every added plugin is broken', async () => {
  // Each broken one is in use, as after a replacement that worked once.
  const { dataFolder, withRecovery } = await import('@netrobot/core');
  const types = ['accounts', 'agents', 'runtime', 'memory', 'gateways', 'safety'];
  const many = ['models', 'channels', 'automation', 'tools'];
  for (const type of [...types, ...many]) await addBroken(type);
  await withRecovery(dataFolder(data), [], async (recovery) => {
    const db = (recovery as unknown as { db: { insertInto: (table: string) => never } }).db;
    for (const type of types) {
      const row = {
        slot: type,
        pluginId: `broken-${type}`,
        dataSet: `broken-${type}`,
        state: 'active',
        worked: 0,
        note: null,
        at: '',
      };
      const insert = db.insertInto('activations') as {
        values: (row: object) => { execute: () => Promise<void> };
      };
      await insert.values(row).execute();
    }
  });
  const code = await newRecoveryCode({ data, bundled });

  const url = await start();
  expect(await (await fetch(`${url}/recovery`)).text()).toContain('Recovery code');
  const before = (await (await ask(url, 'status', code)).json()) as {
    plugins: { id: string; state: string }[];
  };
  const state = (id: string) => before.plugins.find((plugin) => plugin.id === id)?.state;
  expect([state('broken-accounts'), state('broken-safety')]).toEqual(['failed', 'failed']);

  const typed = ` ${code.toLowerCase().replaceAll('-', ' ')}`;
  const after = (await (await ask(url, 'restore', typed)).json()) as typeof before;
  expect(after.plugins.map(({ id }) => id).sort()).toEqual(
    [...types, ...many].map((type) => `example-${type}`).sort(),
  );
  expect(after.plugins.every((plugin) => ['active', 'installed'].includes(plugin.state))).toBe(
    true,
  );
}, 30_000);

test('needs the right code, and says how to make one', async () => {
  const url = await start();
  const without = await ask(url, 'restore', 'anything');
  expect(without.status).toBe(401);
  expect(await without.text()).toContain('npm start -- recovery-code');
  const old = await newRecoveryCode({ data, bundled });
  const code = await newRecoveryCode({ data, bundled });
  for (const wrong of [old, '', code.slice(0, -1)]) {
    expect((await ask(url, 'status', wrong)).status).toBe(401);
  }
  expect((await ask(url, 'status', code)).status).toBe(200);
});

test('opens only from this computer', async () => {
  const address = new URL(await start());
  const status = (headers: Record<string, string>, path = '/recovery') =>
    new Promise((resolve) => {
      request(new URL(path, address), { headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).end();
    });
  expect(await status({})).toBe(200);
  // A website whose name was pointed at this computer.
  expect(await status({ host: 'evil.example' })).toBe(403);
  expect(await status({ origin: 'https://evil.example' })).toBe(403);
  expect(await status({ 'x-forwarded-for': '203.0.113.9' })).toBe(403);
  // The rest of NetroBot is not closed by this.
  expect(await status({ 'x-forwarded-for': '203.0.113.9' }, '/api/status')).toBe(200);

  const headers = { host: `localhost:${address.port}` };
  expect(isLocal({ ip: '127.0.0.1', headers })).toBe(true);
  expect(isLocal({ ip: '::1', headers })).toBe(true);
  expect(isLocal({ ip: '192.168.1.7', headers })).toBe(false);
  expect(isLocal({ ip: '172.17.0.1', headers })).toBe(false);
});
