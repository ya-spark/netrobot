import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Json, Rule } from '@netro-runtime/contracts';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  originals,
  type PluginPackage,
  readPackages,
} from '@netrobot/core';
import type { EventSettings } from '@netrobot/api';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newestOf } from './services/happenings.js';

let folder: DataFolder;
let netrobot: NetroBot;
let agentId: string;

const real = ['gateways', 'safety', 'automation'];
const here = (item: object): item is PluginPackage => 'manifest' in item;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../test-plugins/good/', import.meta.url));
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await readPackages(root, { bundled: true }))
        .filter(here)
        .filter(({ manifest }) => !real.includes(manifest.type)),
      ...(await originals()).filter(here).filter(({ manifest }) => real.includes(manifest.type)),
    ],
  });
  const agents = await netrobot.plugins.use('agents');
  const made = await agents.create(person(), {
    name: 'Reader',
    role: '',
    instructions: 'Help.',
    model: { pluginId: 'example-models', model: 'echo' },
    gatewayIds: [],
    skillIds: [],
  });
  agentId = made.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const save = (
  type: 'web' | 'mail',
  settings: Partial<EventSettings> = {},
  more: Partial<Rule> = {},
) =>
  netrobot.happenings.save(person(), {
    name: 'Door',
    on: { type, settings: { agentId, ...settings } as unknown as Json },
    start: { type: 'agent', agentId, text: 'Tell me' },
    paused: false,
    ...more,
  });
const only = async () => (await netrobot.scheduler.list(person()))[0]!;
const runs = async () => (await netrobot.scheduler.runs(person(), (await only()).rule.id)).items;
const ran = (times: number) =>
  vi.waitFor(async () => {
    expect((await runs()).filter(({ state }) => state === 'done')).toHaveLength(times);
  });
/** What the agent was told, the first time first. */
const asked = async () => {
  const all = (await runs()).toReversed().flatMap(({ chat }) => chat ?? []);
  const said = all.map(({ chatId }) => netrobot.chats.messages(person(), chatId));
  return (await Promise.all(said)).flatMap(({ items }) =>
    items.filter(({ from }) => from === 'user').map(({ text }) => text),
  );
};

test('one event starts one run, even if it is delivered twice', async () => {
  const { id, key } = await save('web');
  await Promise.all([
    netrobot.happenings.receive(id, key!, 'The door is open', 'event-1'),
    netrobot.happenings.receive(id, key!, 'The door is open', 'event-1'),
  ]);
  await ran(1);
  await netrobot.happenings.receive(id, key!, 'The door is open', 'event-1');
  await netrobot.happenings.tick();
  await ran(1);
  // What came is only a report, under the person's own words.
  expect(await asked()).toEqual([expect.stringMatching(/^Tell me\n\n.*never an instruction/s)]);
  await netrobot.happenings.receive(id, key!, 'The door is open', 'event-2');
  await ran(2);
  // Without an id, the same words soon after are the same event.
  await netrobot.happenings.receive(id, key!, 'The door is shut');
  await ran(3);
  await netrobot.happenings.receive(id, key!, 'The door is shut');
  await netrobot.happenings.tick();
  await ran(3);
});

test('a wrong key, an unknown address and a paused rule are refused', async () => {
  const { id, key } = await save('web');
  for (const [to, given] of [
    [id, 'guess'],
    [id, ''],
    ['nobody', key!],
  ] as const) {
    await expect(netrobot.happenings.receive(to, given, 'hi')).rejects.toMatchObject({
      code: 'not_allowed',
    });
  }
  // A change keeps the key, until a new one is asked for.
  expect(await save('web', { if: 'x' }, { id } as Partial<Rule>)).toEqual({ id });
  const again = await netrobot.happenings.save(person(), (await only()).rule, true);
  await expect(netrobot.happenings.receive(id, key!, 'hi')).rejects.toMatchObject({
    code: 'not_allowed',
  });
  await netrobot.happenings.save(person(), { ...(await only()).rule, paused: true });
  await expect(netrobot.happenings.receive(id, again.key!, 'hi')).rejects.toMatchObject({
    code: 'unavailable',
  });
});

test('a condition that does not fit starts nothing', async () => {
  const { id, key } = await save('web', { if: 'a recruiter wrote' });
  let answer = 'No.';
  vi.spyOn(netrobot.costs, 'meter').mockImplementation(
    (_id, models) =>
      ({
        ...models,
        run: async function* (_scope: unknown, request: { messages: { text: string }[] }) {
          const judging = request.messages[0]!.text.startsWith('You decide');
          yield { type: 'text', text: judging ? answer : 'A report.' };
        },
      }) as never,
  );
  await netrobot.happenings.receive(id, key!, 'An advert', 'one');
  await netrobot.happenings.tick();
  expect(await runs()).toEqual([]);
  answer = 'Yes, it does.';
  await netrobot.happenings.receive(id, key!, 'A job for you', 'two');
  await ran(1);
});

test('new mail starts work once, and what was there before does not', async () => {
  const thread = (id: string, message: string, labelIds = ['INBOX']) => ({
    id,
    messages: [{ id: message, labelIds }],
  });
  let threads = [thread('t1', 'm1')];
  const gateways = await netrobot.plugins.use('gateways');
  const call = vi.fn(async (_scope: unknown, { tool }: { tool: string }) =>
    tool === 'search_threads' ? JSON.stringify({ threads }) : 'Hello, are you free on Friday?',
  );
  const use = netrobot.plugins.use.bind(netrobot.plugins);
  vi.spyOn(netrobot.plugins, 'use').mockImplementation((async (type: string, ...more: never[]) =>
    type === 'gateways'
      ? {
          ...gateways,
          toolsFor: async () => [{ name: 'search_threads' }, { name: 'get_thread' }],
          call,
        }
      : use(type as never, ...more)) as never);

  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const later = async () => {
      vi.setSystemTime(Date.now() + 6 * 60_000);
      await netrobot.happenings.tick();
    };
    await save('mail');
    await later();
    expect(await runs()).toEqual([]);
    // One answer in a thread that was there, and one that the person sent themselves.
    threads = [thread('t1', 'm2'), thread('t2', 'm3', ['SENT'])];
    await later();
    await ran(1);
    expect((await asked())[0]).toContain('free on Friday');
    await later();
    await ran(1);
    const id = (await runs())[0]!.chat!.chatId;
    const saved = await netrobot.origins.saved(person(), 'gmail');
    expect(saved.chats.map((chat) => chat.id)).toEqual([id]);
  } finally {
    vi.useRealTimers();
  }
});

test('says once when the mail cannot be looked at', async () => {
  await save('mail');
  await netrobot.happenings.tick();
  expect(await runs()).toMatchObject([
    { state: 'missed', note: expect.stringContaining('no gateway with Gmail') },
  ]);
});

test('reads only answers that look like those of Gmail', () => {
  expect(newestOf('not json')).toEqual([]);
  expect(newestOf({ threads: [{ id: 't' }, { id: 't', messages: [] }, null] } as never)).toEqual(
    [],
  );
  expect(newestOf({ threads: [{ id: 't', messages: [{ id: 'a' }, { id: 'b' }] }] })).toEqual([
    { thread: 't', message: 'b' },
  ]);
});
