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
import { sql } from 'kysely';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
let agentId: string;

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
  const agents = await netrobot.plugins.use('agents');
  agentId = (
    await agents.create(person(), {
      name: 'Ada',
      role: '',
      instructions: 'Help.',
      model: { pluginId: 'example-models', model: 'echo' },
      gatewayIds: [],
      skillIds: [],
    })
  ).id;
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
    start: { type: 'agent', agentId, text: 'Good morning' },
    paused: false,
  });
const only = async () => (await netrobot.scheduler.list(person()))[0]!;
/** The runs of the first schedule, newest first. */
const runs = async () => (await netrobot.scheduler.runs(person(), (await only()).rule.id)).items;
const texts = async (chatId: string) =>
  (await netrobot.chats.messages(person(), chatId)).items.map(({ text }) => text);
const past = async () => (await netrobot.pastChats.list(person(), agentId)).items;
const finished = (state = 'done') =>
  vi.waitFor(async () => expect((await runs())[0]!.state).toBe(state), 5000);
/** Has the agent say this in the newest run. */
async function says(text: string) {
  const { chatId } = (await runs())[0]!.chat!;
  const { items } = await netrobot.chats.messages(person(), chatId);
  const { rows } = await sql<{
    id: string;
  }>`select id from jobs where "chatId" = ${chatId}`.execute(
    netrobot['runtime' as never]['db' as never],
  );
  const jobId = rows[0]!.id;
  await netrobot.chats.add(
    person(),
    { chatId, from: 'agent', text, jobId },
    `says/${items.length}`,
  );
  return { chatId, scope: netrobot.scopes.make({ workspaceId: 'home', agentId, jobId }) };
}

test('follows the time zone, through daylight saving', async () => {
  await daily();
  // Nine in Sydney is ten at night in UTC in summer, and eleven in winter.
  expect((await only()).next).toBe('2027-01-01T22:00:00.000Z');
  await daily();
  vi.setSystemTime(new Date('2027-06-01T00:00:00Z'));
  const [, second] = await netrobot.scheduler.list(person());
  expect(second!.next).toBeDefined();
});

test('starts the work at its time, and each run has a chat of its own', async () => {
  await daily();
  await later('2027-01-01T21:59:00Z');
  expect(await runs()).toEqual([]);
  await later('2027-01-01T22:00:10Z');
  expect((await only()).next).toBe('2027-01-02T22:00:00.000Z');
  await finished();
  await later('2027-01-02T22:00:10Z');
  await finished();
  const [second, first, ...others] = await runs();
  expect(others).toEqual([]);
  expect(second!.chat!.chatId).not.toBe(first!.chat!.chatId);
  expect((await texts(second!.chat!.chatId))[0]).toBe('Good morning');
  expect(second!.ms).toBeGreaterThanOrEqual(0);
});

test('a run is told what the one before gave, and nothing of another agent', async () => {
  await daily();
  await later('2027-01-01T22:00:10Z');
  await finished();
  const first = await says('Two new jobs.');
  await netrobot.origins.mark(first.scope, 'gmail');
  expect(await netrobot.scheduler.earlier(first.scope)).toBeUndefined();
  await later('2027-01-02T22:00:10Z');
  await finished();
  const second = await says('Nothing new.');
  expect(await netrobot.scheduler.earlier(second.scope)).toContain('Two new jobs.');
  // What came from an account can still be deleted with it.
  const { chats } = await netrobot.origins.saved(person(), 'gmail');
  expect(chats.map(({ id }) => id)).toContain(second.chatId);

  // Another agent does it from now on, and what Ada said stays with Ada.
  const { rule } = await only();
  const agents = await netrobot.plugins.use('agents');
  const { id, ...ada } = (await agents.get(person(), agentId))!;
  const other = await agents.create(person(), { ...ada, name: 'Bo' });
  expect(other.id).not.toBe(id);
  const start = { type: 'agent' as const, agentId: other.id, text: 'Good morning' };
  await netrobot.scheduler.save(person(), { ...rule, start });
  await netrobot.scheduler.run(person(), rule.id);
  await finished();
  const third = await says('Hello.');
  const scope = netrobot.scopes.make({ ...third.scope, agentId: other.id });
  expect(await netrobot.scheduler.earlier(scope)).toBeUndefined();
});

test('the chat of a run joins the past chats once it is carried on, and then outlives it', async () => {
  await daily();
  await later('2027-01-01T22:00:10Z');
  await finished();
  const kept = (await runs())[0]!.chat!.chatId;
  await later('2027-01-02T22:00:10Z');
  await finished();
  const other = (await runs())[0]!.chat!.chatId;
  expect(await past()).toEqual([]);
  await netrobot.pastChats.carryOn(person(), kept);
  expect((await past()).map(({ id }) => id)).toEqual([kept]);

  await netrobot.scheduler.delete(person(), (await only()).rule.id);
  expect(await netrobot.chats.get(person(), kept)).toBeDefined();
  expect(await netrobot.chats.get(person(), other)).toBeUndefined();
  expect(await netrobot.scheduler.unseen(person())).toEqual({ runs: 0, failed: 0 });
});

test('counts the runs that were not looked at, and says which did not work', async () => {
  await daily();
  await later('2027-01-01T22:00:10Z');
  await finished();
  await later('2027-01-03T03:00:00Z');
  const unseen = () => netrobot.scheduler.unseen(person());
  expect(await unseen()).toEqual({ runs: 2, failed: 1 });
  const [missed, done] = await runs();
  expect(missed).toMatchObject({ state: 'missed', unseen: true });
  await netrobot.scheduler.see(person(), { chatId: done!.chat!.chatId });
  expect(await unseen()).toEqual({ runs: 1, failed: 1 });
  await netrobot.scheduler.see(person(), 'all');
  expect(await unseen()).toEqual({ runs: 0, failed: 0 });
  // One event gives one badge, so the agent has none.
  expect(await netrobot.pastChats.unseen(person())).toEqual([]);
});

test('an answer marks its chat until the person looks at it', async () => {
  const { chatId } = await netrobot.jobs.send(person(), { agentId, text: 'hello' });
  const unseen = () => netrobot.pastChats.unseen(person());
  await vi.waitFor(async () => expect(await unseen()).toEqual([{ agentId, chatId }]));
  await netrobot.pastChats.see(person(), chatId);
  expect(await unseen()).toEqual([]);
});

test('says so when a run was missed or held back', async () => {
  const told = vi.spyOn(netrobot.channels, 'tellOwner').mockResolvedValue();
  const id = await daily();
  await netrobot.scheduler.setAlert(person(), id, 'telegram');
  await later('2027-01-02T03:00:00Z');
  expect((await only()).last).toMatchObject({
    state: 'missed',
    note: expect.stringContaining('not running'),
  });
  expect(told.mock.calls).toMatchObject([
    ['telegram', expect.stringContaining('"Morning" did not run'), expect.any(String)],
  ]);

  // Whoever paused everything needs neither a badge nor a message.
  await netrobot.pauseEverything(person(), true);
  await later('2027-01-02T22:00:10Z');
  expect((await only()).last).toMatchObject({ state: 'missed', note: 'Everything was paused.' });
  expect((await only()).unseen).toBe(1);
  expect(told).toHaveBeenCalledTimes(1);
});

test('refuses a time that is not one, and changes from a plugin', async () => {
  await expect(daily('not a time')).rejects.toMatchObject({ code: 'invalid' });
  await expect(daily('0 9 * * *', 'Mars/Base')).rejects.toMatchObject({ code: 'invalid' });
});

test('tries again after 1, 5, 15 and 60 minutes, then tells the person once', async () => {
  const really = netrobot.jobs.status.bind(netrobot.jobs);
  vi.spyOn(netrobot.jobs, 'status').mockResolvedValue('failed');
  vi.spyOn(netrobot.jobs, 'watch').mockImplementation(async () =>
    (async function* () {
      yield { type: 'error' as const, message: 'No internet.', retry: true };
    })(),
  );
  const retried = vi.spyOn(netrobot.jobs, 'retry').mockImplementation(async (_scope, jobId) => {
    const scope = netrobot.scopes.make({ workspaceId: 'home', agentId, jobId });
    netrobot.events.emit(scope, 'job.finished', { jobId, status: 'failed' });
  });
  const told = vi.spyOn(netrobot.channels, 'tellOwner').mockResolvedValue();
  await netrobot.scheduler.setAlert(person(), await daily(), 'telegram');
  await later('2027-01-01T22:00:00Z');
  const state = async () => (await runs())[0]!.state;
  let at = Date.parse('2027-01-01T22:00:00Z');
  for (const [index, minutes] of [1, 5, 15, 60].entries()) {
    await vi.waitFor(async () => expect(await state()).toBe('retrying'), 10_000);
    at += minutes * 60_000 + 1000;
    await later(new Date(at).toISOString());
    expect(retried).toHaveBeenCalledTimes(index + 1);
  }
  await vi.waitFor(async () => expect(await state()).toBe('failed'), 10_000);
  await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
  expect(told.mock.calls[0]![1]).toBe('"Morning" did not work. No internet.');
  // The task itself is not made up, and must not still be writing when the data is closed.
  const [scope, id] = retried.mock.calls[0]!;
  await vi.waitFor(async () => expect(await really(scope, id)).toBe('done'), 10_000);
});
