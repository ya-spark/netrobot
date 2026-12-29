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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
/** What the model was told first, each time it was asked. */
let told: string[];

/** Stands in for a local model. */
async function model(url: string | URL | Request, init?: RequestInit) {
  const at = String(url instanceof Request ? url.url : url);
  if (at.endsWith('/api/tags')) {
    return Response.json({ models: [{ name: 'small', model: 'small', size: 1, details: {} }] });
  }
  if (at.endsWith('/api/show')) {
    return Response.json({ capabilities: ['completion', 'tools'], model_info: {} });
  }
  const { messages } = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
  if (!messages[0]!.content.startsWith('You check whether')) told.push(messages[0]!.content);
  const message = { role: 'assistant', content: 'Done.' };
  const line = { model: 'small', created_at: '2027-01-01T00:00:00Z', message, done: true };
  return new Response(
    `${JSON.stringify({ ...line, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 })}\n`,
  );
}

beforeEach(async () => {
  told = [];
  vi.stubGlobal('fetch', model);
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter((item): item is PluginPackage => 'manifest' in item),
  });
  await netrobot.firstAgent(person());
  await netrobot.learner.setLearning(person(), false);
});
afterEach(async () => {
  await netrobot.stop();
  vi.unstubAllGlobals();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const zone = 'Europe/Paris';
const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
/** Without the one that comes with NetroBot. */
const schedules = async () =>
  (await netrobot.scheduler.list(person())).filter(({ rule }) => rule.name !== 'Daily news');
const agents = () => netrobot.plugins.use('agents');
const answer = (step: number, text: string | null) =>
  netrobot.intro.answer(person(), step, text, zone);
const said = async (chatId: string) =>
  (await netrobot.chats.messages(person(), chatId)).items.map(({ text }) => text);
async function ask(agentId: string) {
  const job = await netrobot.jobs.send(person(), { agentId, text: 'Hello' });
  await vi.waitFor(
    async () => expect(await netrobot.jobs.status(person(), job.id)).toBe('done'),
    // Hosted runners can be slow.
    { timeout: 10_000 },
  );
  return told.at(-1)!;
}

test('the first chat fills in the profile, which the main assistant then follows', async () => {
  await netrobot.finishSetup(person(), 'ollama');
  const { agentId, chatId } = await netrobot.intro.start(person());
  await answer(0, 'Call me Sam. I run a bakery.');
  // Pressed twice.
  await answer(0, 'Again');
  await expect(answer(1, 'x'.repeat(41))).rejects.toThrow('just a name');
  await answer(1, 'Max');
  await answer(2, 'Short and direct');
  await answer(3, 'write to customers');
  await expect(answer(4, 'maybe')).rejects.toThrow('Choose one');
  await answer(4, '07:00');

  expect(await netrobot.profile.get(person())).toEqual({
    about: 'Call me Sam. I run a bakery.',
    name: 'Max',
    personality: 'Short and direct',
    rules: 'Never do this without asking me first: write to customers',
    checkIn: '07:00',
  });
  const [schedule] = await schedules();
  expect(schedule!.rule).toMatchObject({
    on: { cron: '0 7 * * *', timeZone: zone },
    start: { agentId },
  });
  expect(await netrobot.intro.open(person())).toBe(false);
  expect(await netrobot.intro.step(person(), chatId)).toBeUndefined();
  const texts = await said(chatId);
  expect(texts).toHaveLength(11);
  expect(texts.at(-1)).toContain('What would you like help with first?');
  // None of it asked the AI model.
  expect(told).toEqual([]);

  const main = await ask(agentId);
  expect(main).toContain('You are Max.');
  expect(main).toContain('I run a bakery');
  expect(main).toContain('Short and direct');
  expect(main).toContain('write to customers');

  // Another agent knows who the user is. The rest is for the main assistant.
  const { model } = (await (await agents()).get(person(), agentId))!;
  const other = await (
    await agents()
  ).create(person(), {
    name: 'Other',
    role: '',
    instructions: '',
    gatewayIds: [],
    skillIds: [],
    ...(model && { model }),
  });
  const second = await ask(other.id);
  expect(second).toContain('I run a bakery');
  expect(second).not.toContain('Short and direct');
  expect(second).not.toContain('write to customers');
});

test('who the user is and what they prefer is known by all on the shared memory', async () => {
  await netrobot.finishSetup(person(), 'ollama');
  await netrobot.profile.save(person(), { about: 'Call me Bob.' }, zone);
  const [main] = await (await agents()).list(person());
  const another = async (name: string, memoryIds?: string[]) =>
    (await agents()).create(person(), {
      name,
      role: '',
      instructions: '',
      model: main!.model!,
      gatewayIds: [],
      skillIds: [],
      ...(memoryIds && { memoryIds }),
    });
  const writer = await another('Writer');
  const outsider = await another('Outsider', ['own']);
  const memory = await netrobot.plugins.use('memory');
  const fact = {
    layer: 'user',
    ownerId: 'home',
    source: { type: 'chat', id: 'c' },
    sensitive: false,
  } as const;
  await memory.save(person(), {
    ...fact,
    text: 'The user prefers short answers',
    group: 'About you',
  });
  for (let i = 0; i < 31; i++) {
    await memory.save(person(), { ...fact, text: `Hello ${i}`, group: 'Work' });
  }

  const known = await ask(writer.id);
  expect(known).toContain(
    'About the user. Act on what they prefer:\nCall me Bob.\n- The user prefers short answers',
  );
  expect(known.split('prefers short answers')).toHaveLength(2);
  const other = await ask(outsider.id);
  expect(other).not.toContain('Bob');
  expect(other).not.toContain('short answers');
});

test('questions can be skipped, one or all, and nothing is saved', async () => {
  await netrobot.finishSetup(person(), 'ollama');
  const { chatId } = await netrobot.intro.start(person());
  await answer(0, null);
  expect(await netrobot.intro.step(person(), chatId)).toMatchObject({ step: 1 });
  await netrobot.intro.skip(person());
  expect(await netrobot.intro.open(person())).toBe(false);
  expect((await said(chatId)).at(-1)).toContain('What would you like help with first?');
  expect(await netrobot.profile.get(person())).toEqual({
    about: '',
    name: 'Netro Assistant',
    personality: '',
    rules: '',
    checkIn: null,
  });
  expect(await schedules()).toEqual([]);
});

test('a first chat that was deleted can be started again', async () => {
  await netrobot.finishSetup(person(), 'ollama');
  const first = await netrobot.intro.start(person());
  expect(await netrobot.intro.start(person())).toEqual(first);
  await netrobot.chats.delete(person(), first.chatId);
  expect(await netrobot.intro.open(person())).toBe(true);
  expect((await netrobot.intro.start(person())).chatId).not.toBe(first.chatId);
});

test('the morning summary is one schedule, turned on, moved and off', async () => {
  const set = (checkIn: string | null) => netrobot.profile.save(person(), { checkIn }, zone);
  await set(null);
  expect(await schedules()).toEqual([]);
  await set('08:30');
  const [{ rule }] = (await schedules()) as [{ rule: { id: string } }];
  // Only on weekdays, as chosen on the Schedules screen.
  await netrobot.scheduler.save(person(), {
    ...(rule as Parameters<typeof netrobot.scheduler.save>[1]),
    on: { type: 'time', cron: '30 8 * * 1-5', timeZone: zone },
  });
  await set('09:00');
  await set(null);
  const all = await schedules();
  expect(all).toHaveLength(1);
  expect(all[0]!.rule).toMatchObject({ paused: true, on: { cron: '0 9 * * 1-5' } });
  expect((await netrobot.profile.get(person())).checkIn).toBeNull();
  await expect(set('25:00')).rejects.toThrow('Choose a time');
});

test('an agent cannot read or change the profile itself', async () => {
  const agent = netrobot.scopes.make({ workspaceId: 'home', agentId: 'a' });
  await expect(netrobot.profile.get(agent)).rejects.toThrow('Only you');
  await expect(netrobot.profile.save(agent, { rules: '' }, zone)).rejects.toThrow('Only you');
  await expect(netrobot.tips.get(agent)).rejects.toThrow('you alone');
});

test('tips come now and then, once each, and only for what is not used', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const at = (days: number) => vi.setSystemTime(Date.now() + days * 24 * 60 * 60_000);
    const tip = async () => (await netrobot.tips.get(person()))?.id;
    // With the starter skills and the schedule that is switched off, which are not used yet.
    await netrobot.finishSetup(person(), 'ollama');
    expect(await tip()).toBeUndefined();
    at(1.1);
    expect(await tip()).toBe('gmail');
    expect(await tip()).toBe('gmail');
    await netrobot.tips.close(person(), 'gmail');
    expect(await tip()).toBeUndefined();

    // The morning summary is not a schedule of their own.
    await netrobot.profile.save(person(), { checkIn: '08:00' }, zone);
    at(3);
    expect(await tip()).toBe('schedules');
    at(3);
    expect(await tip()).toBe('agents');
    await (
      await agents()
    ).create(person(), { name: 'B', role: '', instructions: '', gatewayIds: [], skillIds: [] });
    expect(await tip()).toBeUndefined();

    at(3);
    await netrobot.tips.set(person(), false);
    expect(await tip()).toBeUndefined();
    await netrobot.tips.set(person(), true);
    expect(await tip()).toBe('telegram');
    await netrobot.costs.setCap(person(), 5);
    at(3);
    expect(await tip()).toBe('skills');
    at(3);
    expect(await tip()).toBe('backups');
    at(3);
    expect(await tip()).toBe('permissions');
    at(3);
    expect(await tip()).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
