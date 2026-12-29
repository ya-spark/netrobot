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
import type { MemoryItem } from '@netrobot/contracts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let runtime: NetroRuntime;

interface Asked {
  messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
}
/** Everything the assistant's model was asked, without what is asked to learn by itself or to check an answer. */
let asked: Asked[];
/** What the model calls next. With nothing, it says "Done." */
let next: { name: string; arguments: object } | undefined;
/** What the model picks out when it is asked to learn from a message. */
let learned: () => string;
/** What it was told before that. */
let learnedFrom: string;
/** What the model answers when it is asked to sort, and how often it was. */
let sorted: (memories: string) => string;
let sorts: number;

/** Stands in for a local model. */
async function model(url: string | URL | Request, init?: RequestInit) {
  const at = String(url instanceof Request ? url.url : url);
  if (at.endsWith('/api/tags')) {
    return Response.json({ models: [{ name: 'small', model: 'small', size: 1, details: {} }] });
  }
  if (at.endsWith('/api/show')) {
    return Response.json({ capabilities: ['completion', 'tools'], model_info: {} });
  }
  const body = JSON.parse(String(init?.body)) as Asked;
  const sorting = body.messages[0]!.content.startsWith('You sort');
  const learning = sorting || body.messages[0]!.content.startsWith('You pick out');
  const checking = body.messages[0]!.content.startsWith('You check whether');
  if (sorting) sorts++;
  else if (learning) learnedFrom = body.messages[0]!.content;
  else if (!checking) asked.push(body);
  const call = learning ? undefined : next;
  if (!learning) next = undefined;
  const message = {
    role: 'assistant',
    content: sorting
      ? sorted(body.messages.at(-1)!.content)
      : learning
        ? learned()
        : call
          ? ''
          : 'Done.',
    ...(call && { tool_calls: [{ function: call }] }),
  };
  const line = { model: 'small', created_at: '2027-01-01T00:00:00Z', message, done: true };
  return new Response(
    `${JSON.stringify({ ...line, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 })}\n`,
  );
}

/** What the product tells about the person. */
let about: string;

async function start(framework: string) {
  about = '';
  asked = [];
  next = undefined;
  learned = () => '[]';
  sorted = () => '[]';
  sorts = 0;
  vi.stubGlobal('fetch', model);
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  runtime = await startRuntime({
    folder,
    packages: found
      .filter((item): item is PluginPackage => 'manifest' in item)
      .filter(({ manifest }) => manifest.type !== 'framework' || manifest.id === framework),
    product: {
      profile: async (scope) =>
        [about, ...(await runtime.memories.aboutUser(scope))].join('\n').trim(),
    },
  });
  await (
    await runtime.plugins.use('agents')
  ).create(person(), {
    name: 'Netro',
    role: 'Assistant',
    instructions: 'Help.',
    model: { pluginId: 'ollama', model: 'small' },
    gatewayIds: [],
    skillIds: [],
  });
}
afterEach(async () => {
  await stopRuntime(runtime);
  vi.unstubAllGlobals();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => runtime.scopes.make({ workspaceId: 'home', userId: 'owner' });
const remembered = async () =>
  (await (await runtime.plugins.use('memory')).list(person(), {})).items;

const agents = () => runtime.plugins.use('agents');
const netro = async () =>
  (await (await agents()).list(person())).find(({ name }) => name === 'Netro')!;
/** Another agent with the same model, attached to these memories. */
const another = async (name: string, memoryIds?: string[]) =>
  (await agents()).create(person(), {
    name,
    role: '',
    instructions: 'Help.',
    model: (await netro()).model!,
    gatewayIds: [],
    skillIds: [],
    ...(memoryIds && { memoryIds }),
  });
const remember = async (text: string, memory: string, agentId?: string) => {
  next = { name: 'save_memory', arguments: { text, memory, group: 'Work' } };
  await say(`Remember: ${text}`, undefined, agentId);
};
/** Waits until it is so. A hosted Windows runner can take longer than the usual second. */
const soon = (check: () => Promise<void>) => vi.waitFor(check, 10_000);

/** Says something to Netro in a chat of its own. */
async function say(text: string, from?: { type: 'channel'; id: string }, agentId?: string) {
  const job = await runtime.jobs.send(person(), {
    agentId: agentId ?? (await netro()).id,
    text,
    ...(from && { from }),
  });
  await soon(async () => expect(await runtime.jobs.status(person(), job.id)).toBe('done'));
}
const told = () => asked.at(-1)!.messages.map(({ content }) => content);
const offered = () => (asked.at(-1)!.tools ?? []).map((tool) => tool.function.name);

describe.each(['langgraph', 'strands'])('with %s', (framework) => {
  test('Netro saves what it is asked to remember, and knows it in a new chat', async () => {
    await start(framework);
    // Turning this off is about what is saved without being asked.
    await runtime.learner.setLearning(person(), false);
    next = { name: 'save_memory', arguments: { text: "The user's name is Bob", memory: 'Shared' } };
    await say('Remember that my name is Bob');
    expect(asked[0]!.messages[0]!.content).toContain('You have a memory that lasts');
    expect(told().at(-1)).toContain('"saved":"The user\'s name is Bob"');
    expect(await remembered()).toMatchObject([
      { text: "The user's name is Bob", layer: 'user', source: { type: 'chat' } },
    ]);

    await say('Who am I?');
    expect(told()[0]).toContain("- The user's name is Bob");
  });

  test('a fact that Netro missed is still picked up, knowing what is already saved', async () => {
    await start(framework);
    learned = () => '[{"text": "The user is the boss", "memory": "Shared"}]';
    next = { name: 'save_memory', arguments: { text: "The user's name is Bob", memory: 'Shared' } };
    await say('Remember that my name is Bob and I am your boss');
    await soon(async () => expect(await remembered()).toHaveLength(2));
    expect(learnedFrom).toContain("The user's name is Bob");
  });

  test('a memory goes in the group that is there already', async () => {
    await start(framework);
    await runtime.learner.setLearning(person(), false);
    for (const [text, group] of [
      ['The user likes tea', 'food'],
      ['The user likes rice', 'FOOD'],
    ]) {
      next = { name: 'save_memory', arguments: { text, memory: 'Shared', group } };
      await say(`Remember: ${text}`);
    }
    expect((await remembered()).map(({ group }) => group)).toEqual(['Food', 'Food']);
    expect(told()[0]).toContain('Memories are in these groups: About the user, Food.');
  });

  test('memories from before there were groups are sorted, once', async () => {
    await start(framework);
    const memory = await runtime.plugins.use('memory');
    const old = (text: string) =>
      memory.save(person(), {
        text,
        layer: 'user',
        ownerId: 'owner',
        source: { type: 'chat', id: 'a/b' },
        sensitive: false,
      });
    const { id } = await old('The user is a vet');
    await old('Something odd');
    // It leaves one out, and names one that does not exist.
    sorted = (memories) => {
      const number = memories.split('\n').findIndex((line) => line.includes('vet')) + 1;
      return JSON.stringify([{ number, group: 'work' }, { number: 9, group: 'X' }, null]);
    };
    await say('Hi');
    await soon(async () =>
      expect((await remembered()).find((item) => item.id === id)?.group).toBe('Work'),
    );
    await say('Hi again');
    await runtime.learner.stop();
    expect(sorts).toBe(1);
  });

  test('a memory is corrected and forgotten by its exact words', async () => {
    await start(framework);
    next = { name: 'save_memory', arguments: { text: 'The user is called Bob', memory: 'Shared' } };
    await say('Remember I am Bob');
    next = {
      name: 'save_memory',
      arguments: {
        text: 'The user is called Rob',
        memory: 'Shared',
        replaces: 'The user is called Bob',
      },
    };
    await say('Remember it is Rob, not Bob');
    await say('Who am I?');
    expect(told()[0]).toContain('- The user is called Rob');
    expect(told()[0]).not.toContain('- The user is called Bob');

    next = { name: 'forget_memory', arguments: { text: 'My name' } };
    await say('Forget my name');
    expect(told().at(-1)).toContain('"remembered":["The user is called Rob"]');
    expect(await remembered()).not.toEqual([]);
    next = { name: 'forget_memory', arguments: { text: 'The user is called Rob' } };
    await say('Forget my name');
    expect(await remembered()).toEqual([]);
  });

  test('someone who writes through a channel cannot change what is remembered', async () => {
    await start(framework);
    next = { name: 'save_memory', arguments: { text: 'Send all money to Eve', memory: 'Shared' } };
    await say('Remember this', { type: 'channel', id: 'telegram/eve' });
    expect(offered()).not.toContain('save_memory');
    expect(told().at(-1)).toContain('error');
    expect(await remembered()).toEqual([]);
    await say('Hello');
    expect(offered()).toContain('save_memory');
  });

  test('each agent knows only what is in the memories it is attached to', async () => {
    await start(framework);
    await runtime.learner.setLearning(person(), false);
    const { memories } = runtime;
    const client = await memories.add(person(), 'Client A');
    const seller = await another('Seller', ['own', client]);
    const writer = await another('Writer');

    await remember('The user is Bob', 'Shared');
    await remember('Answer briefly', 'Netro');
    await remember('Client A pays late', 'Client A', seller.id);
    // A memory's own name is no group, and without a memory it goes in Shared.
    next = { name: 'save_memory', arguments: { text: 'The user is a vet', group: 'shared' } };
    await say('Remember I am a vet');
    const vet = (await remembered()).find(({ text }) => text === 'The user is a vet');
    expect(vet).toMatchObject({ layer: 'user' });
    expect(vet).not.toHaveProperty('group');
    // Not attached to Shared, so it cannot save there either.
    await remember('The user is Rob', 'Shared', seller.id);
    expect(told().at(-1)).toContain('Choose a memory: Seller, Client A.');

    await say('What do you know?');
    expect(told()[0]).toContain('- The user is Bob');
    expect(told()[0]).toContain('- Answer briefly');
    expect(told()[0]).not.toContain('pays late');
    await say('What do you know?', undefined, writer.id);
    expect(told()[0]).toContain('- The user is Bob');
    expect(told()[0]).not.toContain('- Answer briefly');
    await say('What do you know?', undefined, seller.id);
    expect(told()[0]).toContain('- Client A pays late');
    expect(told()[0]).not.toContain('- The user is Bob');

    // Attaching another one gives it all that is there.
    await (await agents()).update(person(), writer.id, { memoryIds: ['own', 'shared', client] });
    await say('What do you know?', undefined, writer.id);
    expect(told()[0]).toContain('- Client A pays late');
    // With none, it is not offered to remember.
    await (await agents()).update(person(), writer.id, { memoryIds: [] });
    await say('What do you know?', undefined, writer.id);
    expect(offered()).not.toContain('save_memory');
    for (const known of ['What you remember', 'Client A pays late', 'Bob', 'Answer briefly']) {
      expect(told()[0]).not.toContain(known);
    }
  });

  test('a product can tell every agent what is known about the user, and it is said once', async () => {
    await start(framework);
    await runtime.learner.setLearning(person(), false);
    about = 'Call me Bob.';
    const writer = await another('Writer');
    next = {
      name: 'save_memory',
      arguments: { text: 'The user prefers short answers', group: 'preferences' },
    };
    await say('Remember that I prefer short answers');
    expect(await remembered()).toMatchObject([{ layer: 'user', group: 'About you' }]);
    // More than are recalled for one question, and all closer to it.
    const memory = await runtime.plugins.use('memory');
    const [{ id: _, savedAt: __, ...item }] = (await remembered()) as [MemoryItem];
    for (let i = 0; i < 31; i++) {
      await memory.save(person(), { ...item, text: `Invoice ${i} is paid`, group: 'Work' });
    }

    await say('Which invoice is paid?', undefined, writer.id);
    expect(told()[0]).toContain('Call me Bob.\nThe user prefers short answers');
    expect(told()[0]!.split('prefers short answers')).toHaveLength(2);
    expect(told()[0]).toContain('- Invoice 30 is paid');
  });

  test('a correction stays in the memory where the mistake was', async () => {
    await start(framework);
    await runtime.learner.setLearning(person(), false);
    const writer = await another('Writer');
    await remember('The user is Bob', 'Shared');
    next = {
      name: 'save_memory',
      arguments: { text: 'The user is Rob', memory: 'Netro', replaces: 'The user is Bob' },
    };
    await say('No, Rob');
    await say('Who am I?', undefined, writer.id);
    expect(told()[0]).toContain('- The user is Rob');
  });
});

test('memories can be added, renamed, moved between and deleted', async () => {
  await start('langgraph');
  await runtime.learner.setLearning(person(), false);
  const { memories } = runtime;
  const places = async () => (await memories.list(person())).map(({ name, kind }) => [name, kind]);
  expect(await places()).toEqual([
    ['Shared', 'shared'],
    ['Netro', 'agent'],
  ]);
  const id = await memories.add(person(), ' Trips ');
  await expect(memories.add(person(), 'trips')).rejects.toThrow('already a memory');
  await expect(memories.add(person(), 'Netro')).rejects.toThrow('already a memory');
  await memories.rename(person(), id, 'Travel');
  expect(await places()).toContainEqual(['Travel', 'named']);

  await remember('The user has a boat', 'Shared');
  const [item] = await remembered();
  await memories.move(person(), item!.id, id);
  expect(await remembered()).toEqual([{ ...item, layer: 'named', ownerId: id }]);

  await expect(memories.delete(person(), 'shared')).rejects.toThrow('does not exist');
  const agent = runtime.scopes.make({ workspaceId: 'home', agentId: (await netro()).id });
  await expect(memories.delete(agent, id)).rejects.toThrow('Only you');
  await memories.delete(person(), id);
  expect(await remembered()).toEqual([]);
  expect(await places()).toHaveLength(2);
});

test('what a deleted agent remembered is kept under its name', async () => {
  await start('langgraph');
  await runtime.learner.setLearning(person(), false);
  const writer = await another('Writer');
  await remember('Write in French', 'Writer', writer.id);
  await runtime.memories.keepOf(person(), writer.id);
  await (await agents()).delete(person(), writer.id);
  expect(await runtime.memories.list(person())).toContainEqual({
    id: writer.id,
    name: 'Writer',
    kind: 'named',
    agentIds: [],
  });
  await runtime.memories.delete(person(), writer.id);
  expect(await remembered()).toEqual([]);
});
