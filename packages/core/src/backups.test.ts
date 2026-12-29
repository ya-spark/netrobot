import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  type NetroRuntime,
  type PluginPackage,
  readPackages,
  restore,
  snapshots,
} from '@netrobot/core/runtime';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let base: string;
let folder: DataFolder;
let runtime: NetroRuntime;
let packages: PluginPackage[];

const person = () => runtime.scopes.make({ workspaceId: 'home', userId: 'owner' });
const start = async (at: DataFolder) => {
  runtime = await startRuntime({ folder: at, packages: [...packages] });
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'netrobot-'));
  folder = testFolder(join(base, 'data'));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  await start(folder);
});
afterEach(async () => {
  await stopRuntime(runtime);
  vi.useRealTimers();
  await rm(base, { recursive: true, maxRetries: 5 });
});

test('a new installation makes no backups until asked', async () => {
  await runtime.backups.tick();
  const view = await runtime.backups.view(person());
  expect(view).toMatchObject({ every: 'off', found: [] });
});

test('a scheduled backup runs on time and restores on another computer', async () => {
  const to = join(base, 'safe');
  await runtime.saveSettings(person(), 'claude', { apiKey: 'a-secret-key' });
  const chat = await runtime.chats.create(person(), { agentId: 'a', title: 'Kept' });
  await writeFile(join(folder.files, 'note.txt'), 'hello');
  await runtime.backups.set(person(), { every: 'day', to, keep: 2 });
  await runtime.backups.tick();
  await runtime.backups.tick();
  expect(await snapshots(to, 'test')).toHaveLength(1);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
  await runtime.backups.tick();
  expect(await snapshots(to, 'test')).toHaveLength(2);
  vi.useRealTimers();

  await stopRuntime(runtime);
  const other = testFolder(join(base, 'other'));
  const [newest] = await snapshots(to, 'test');
  // Another computer has a main key of its own.
  await start(other);
  await runtime.saveSettings(person(), 'openai', { apiKey: 'their-own' });
  await stopRuntime(runtime);
  expect(await restore(join(to, newest!), other)).toEqual({ lostKeys: true });
  await start(other);
  expect(await runtime.chats.get(person(), chat.id)).toMatchObject({ title: 'Kept' });
  expect(await readFile(join(other.files, 'note.txt'), 'utf8')).toBe('hello');
});

test('a backup that fails says so', async () => {
  const file = join(base, 'in-the-way');
  await writeFile(file, '');
  await runtime.backups.set(person(), { every: 'day', to: join(file, 'no'), keep: 2 });
  await runtime.backups.tick();
  expect((await runtime.backups.view(person())).last?.problem).toBeDefined();
  const { items } = await runtime.activity.list({ workspaceId: 'home' }, {});
  expect(items[0]).toMatchObject({ action: 'backup.made', result: 'failed' });
});
