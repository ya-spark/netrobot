import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  readPackages,
} from '@netrobot/core';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter(
      (item): item is PluginPackage =>
        'manifest' in item && ['agents', 'models'].includes(item.manifest.type),
    ),
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const manifest = (extra: object = {}) =>
  JSON.stringify({
    id: 'my-tool',
    type: 'tools',
    name: 'My tool',
    description: 'Does a thing',
    author: { name: 'Someone' },
    version: '1.0.0',
    netrobot: '>=0.0.0',
    interface: 1,
    entry: { mcp: { url: 'https://example.com/mcp' } },
    permissions: { network: ['example.com'] },
    dataVersion: 1,
    ...extra,
  });
const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([path, t]) => [path, strToU8(t)])));
const ids = () => netrobot.status().map(({ id }) => id);

test('a plugin is read, added and deleted without touching a file', async () => {
  const bytes = zip({ 'my-tool/netrobot.plugin.json': manifest() });
  const read = await netrobot.library.fromFile(person(), bytes);
  expect(read).toMatchObject({ name: 'My tool', author: 'Someone', needsPassword: false });
  expect(ids()).not.toContain('my-tool');
  await netrobot.library.add(person(), read.token);
  expect(ids()).toContain('my-tool');
  await expect(netrobot.library.fromFile(person(), bytes)).rejects.toThrow('already');
  await netrobot.library.remove(person(), 'my-tool', { data: true });
  expect(ids()).not.toContain('my-tool');
});

test('a damaged plugin, or one for another version, is refused', async () => {
  for (const extra of [{ netrobot: '>=99' }, { type: 'nonsense' }]) {
    const bytes = zip({ 'netrobot.plugin.json': manifest(extra) });
    await expect(netrobot.library.fromFile(person(), bytes)).rejects.toMatchObject({
      code: 'invalid',
    });
  }
});

test('one that came with NetroBot is switched off, and can be brought back', async () => {
  await netrobot.library.remove(person(), 'gemini');
  expect(ids()).not.toContain('gemini');
  expect((await netrobot.library.shelf(person())).removed.map(({ id }) => id)).toEqual(['gemini']);
  await netrobot.library.bringBack(person(), 'gemini');
  expect(ids()).toContain('gemini');
  await expect(netrobot.library.remove(person(), 'standard-agents')).rejects.toThrow('replacement');
});
