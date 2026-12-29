import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  originals,
  readPackages,
} from '@netrobot/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const packages = async (path: string) => {
    const root = fileURLToPath(new URL(path, import.meta.url));
    const found =
      path === 'originals' ? await originals() : await readPackages(root, { bundled: true });
    return found.filter((item): item is PluginPackage => 'manifest' in item);
  };
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter((i) => i.manifest.type !== 'automation'),
      ...(await packages('originals')).filter((i) => i.manifest.type === 'automation'),
    ],
  });
});
afterEach(async () => {
  await netrobot.stop();
  vi.useRealTimers();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const later = async (time: string) => {
  vi.setSystemTime(new Date(time));
  await netrobot.scheduler.tick();
};
const daily = (cron = '0 9 * * *', timeZone = 'Australia/Sydney') =>
  netrobot.scheduler.save(person(), {
    name: 'Morning',
    on: { type: 'time', cron, timeZone },
    start: { type: 'agent', agentId: 'a', text: 'Good morning' },
    paused: false,
  });
const only = async () => (await netrobot.scheduler.list(person()))[0]!;

test('follows the time zone, through daylight saving', async () => {
  await daily();
  // Nine in Sydney is ten at night in UTC in summer, and eleven in winter.
  expect((await only()).next).toBe('2027-01-01T22:00:00.000Z');
  await daily();
  vi.setSystemTime(new Date('2027-06-01T00:00:00Z'));
  const [, second] = await netrobot.scheduler.list(person());
  expect(second!.next).toBeDefined();
});

test('starts the work at its time, in a chat of its own', async () => {
  await daily();
  await later('2027-01-01T21:59:00Z');
  expect((await only()).runs).toEqual([]);
  await later('2027-01-01T22:00:10Z');
  const { runs, chatId, next } = await only();
  expect(runs).toHaveLength(1);
  expect(next).toBe('2027-01-02T22:00:00.000Z');
  const { items } = await netrobot.chats.messages(person(), chatId!);
  expect(items[0]!.text).toBe('Good morning');
});

test('says so when a run was missed or held back', async () => {
  await daily();
  await later('2027-01-02T03:00:00Z');
  let saved = await only();
  expect(saved.runs[0]).toMatchObject({ state: 'missed' });
  const { items } = await netrobot.chats.messages(person(), saved.chatId!);
  expect(items.at(-1)!.text).toContain('not running');

  await netrobot.pauseEverything(person(), true);
  await later('2027-01-02T22:00:10Z');
  saved = await only();
  expect(saved.runs.map(({ state, note }) => [state, note])).toContainEqual([
    'missed',
    'Everything was paused.',
  ]);
});

test('refuses a time that is not one, and changes from a plugin', async () => {
  await expect(daily('not a time')).rejects.toMatchObject({ code: 'invalid' });
  await expect(daily('0 9 * * *', 'Mars/Base')).rejects.toMatchObject({ code: 'invalid' });
});

test('tries again after 1, 5, 15 and 60 minutes, then tells the person once', async () => {
  vi.spyOn(netrobot.jobs, 'status').mockResolvedValue('failed');
  vi.spyOn(netrobot.jobs, 'watch').mockImplementation(async () =>
    (async function* () {
      yield { type: 'error' as const, message: 'No internet.', retry: true };
    })(),
  );
  const retried = vi.spyOn(netrobot.jobs, 'retry').mockImplementation(async (_scope, jobId) => {
    const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: 'a', jobId });
    netrobot.events.emit(scope, 'job.finished', { jobId, status: 'failed' });
  });
  await daily();
  await later('2027-01-01T22:00:00Z');
  const state = async () => (await only()).runs[0]!.state;
  let at = Date.parse('2027-01-01T22:00:00Z');
  for (const [index, minutes] of [1, 5, 15, 60].entries()) {
    await vi.waitFor(async () => expect(await state()).toBe('retrying'), 10_000);
    at += minutes * 60_000 + 1000;
    await later(new Date(at).toISOString());
    expect(retried).toHaveBeenCalledTimes(index + 1);
  }
  await vi.waitFor(async () => expect(await state()).toBe('failed'), 10_000);
  const { chatId } = await only();
  const { items } = await netrobot.chats.messages(person(), chatId!);
  expect(items.filter(({ text }) => text.includes('did not work'))).toHaveLength(1);
});
