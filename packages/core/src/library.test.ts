import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  type NetroRuntime,
  type PluginPackage,
  readPackages,
} from '@netrobot/core/runtime';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let runtime: NetroRuntime;

beforeEach(async () => {
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  runtime = await startRuntime({
    folder,
    packages: found.filter(
      (item): item is PluginPackage =>
        'manifest' in item && ['agents', 'models'].includes(item.manifest.type),
    ),
  });
});
afterEach(async () => {
  await stopRuntime(runtime);
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => runtime.scopes.make({ workspaceId: 'home', userId: 'owner' });
const manifest = (extra: object = {}) =>
  JSON.stringify({
    id: 'my-tool',
    type: 'tools',
    name: 'My tool',
    description: 'Does a thing',
    author: { name: 'Someone' },
    version: '1.0.0',
    runtime: '>=0.0.0',
    interface: 1,
    entry: { mcp: { url: 'https://example.com/mcp' } },
    permissions: { network: ['example.com'] },
    dataVersion: 1,
    ...extra,
  });
const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([path, t]) => [path, strToU8(t)])));
const ids = () => runtime.status().map(({ id }) => id);

test('a plugin is read, added and deleted without touching a file', async () => {
  const bytes = zip({ 'my-tool/netro.plugin.json': manifest() });
  const read = await runtime.library.fromFile(person(), bytes);
  expect(read).toMatchObject({ name: 'My tool', author: 'Someone', needsPassword: false });
  expect(ids()).not.toContain('my-tool');
  await runtime.library.add(person(), read.token);
  expect(ids()).toContain('my-tool');
  await expect(runtime.library.fromFile(person(), bytes)).rejects.toThrow('already');
  await runtime.library.remove(person(), 'my-tool', { data: true });
  expect(ids()).not.toContain('my-tool');
});

test('a damaged plugin, or one for another version, is refused', async () => {
  for (const extra of [{ runtime: '>=99' }, { type: 'nonsense' }]) {
    const bytes = zip({ 'netro.plugin.json': manifest(extra) });
    await expect(runtime.library.fromFile(person(), bytes)).rejects.toMatchObject({
      code: 'invalid',
    });
  }
});

test('one that came with the product is switched off, and can be brought back', async () => {
  await runtime.library.remove(person(), 'gemini');
  expect(ids()).not.toContain('gemini');
  expect((await runtime.library.shelf(person())).removed.map(({ id }) => id)).toEqual(['gemini']);
  await runtime.library.bringBack(person(), 'gemini');
  expect(ids()).toContain('gemini');
  await expect(runtime.library.remove(person(), 'standard-agents')).rejects.toThrow('replacement');
});
