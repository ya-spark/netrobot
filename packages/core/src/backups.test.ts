import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  readPackages,
  restore,
  snapshots,
} from '@netrobot/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let base: string;
let folder: DataFolder;
let netrobot: NetroBot;
let packages: PluginPackage[];

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const start = async (at: DataFolder) => {
  netrobot = await NetroBot.start({ folder: at, packages: [...packages] });
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'netrobot-'));
  folder = dataFolder(join(base, 'data'));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  await start(folder);
});
afterEach(async () => {
  await netrobot.stop();
  vi.useRealTimers();
  await rm(base, { recursive: true, maxRetries: 5 });
});

test('a new installation makes no backups until asked', async () => {
  await netrobot.backups.tick();
  const view = await netrobot.backups.view(person());
  expect(view).toMatchObject({ every: 'off', found: [] });
});

test('a scheduled backup runs on time and restores on another computer', async () => {
  const to = join(base, 'safe');
  await netrobot.saveSettings(person(), 'claude', { apiKey: 'a-secret-key' });
  const chat = await netrobot.chats.create(person(), { agentId: 'a', title: 'Kept' });
  await writeFile(join(folder.files, 'note.txt'), 'hello');
  await netrobot.backups.set(person(), { every: 'day', to, keep: 2 });
  await netrobot.backups.tick();
  await netrobot.backups.tick();
  expect(await snapshots(to, 'netrobot')).toHaveLength(1);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
  await netrobot.backups.tick();
  expect(await snapshots(to, 'netrobot')).toHaveLength(2);
  vi.useRealTimers();

  await netrobot.stop();
  const other = dataFolder(join(base, 'other'));
  const [newest] = await snapshots(to, 'netrobot');
  // Another computer has a main key of its own.
  await start(other);
  await netrobot.saveSettings(person(), 'openai', { apiKey: 'their-own' });
  await netrobot.stop();
  expect(await restore(join(to, newest!), other)).toEqual({ lostKeys: true });
  await start(other);
  expect(await netrobot.chats.get(person(), chat.id)).toMatchObject({ title: 'Kept' });
  expect(await readFile(join(other.files, 'note.txt'), 'utf8')).toBe('hello');
});

test('a backup that fails says so', async () => {
  const file = join(base, 'in-the-way');
  await writeFile(file, '');
  await netrobot.backups.set(person(), { every: 'day', to: join(file, 'no'), keep: 2 });
  await netrobot.backups.tick();
  expect((await netrobot.backups.view(person())).last?.problem).toBeDefined();
  const { items } = await netrobot.activity.list({ workspaceId: 'home' }, {});
  expect(items[0]).toMatchObject({ action: 'backup.made', result: 'failed' });
});
