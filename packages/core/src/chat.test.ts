import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JobEvent } from '@netrobot/contracts';
import {
  type DataFolder,
  type NetroRuntime,
  type PluginPackage,
  readPackages,
} from '@netrobot/core/runtime';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let runtime: NetroRuntime;

interface Said {
  thinking?: string;
  content?: string;
  call?: { name: string; arguments: object };
  /** Says it only after this. */
  after?: Promise<void>;
}
/** What the model says each time it is asked. With nothing left, it says "Done." */
let says: Said[];
interface Asked {
  messages: { role: string; content: string }[];
  tools?: { function: { name: string; description: string } }[];
}
let asked: Asked[];
/** Holds the model back until it is called. */
let hold: Promise<void> | undefined;

/** Stands in for a local model that thinks. */
async function model(url: string | URL | Request, init?: RequestInit) {
  const at = String(url instanceof Request ? url.url : url);
  if (at.endsWith('/api/tags')) {
    return Response.json({ models: [{ name: 'small', model: 'small', size: 1, details: {} }] });
  }
  if (at.endsWith('/api/show')) {
    return Response.json({ capabilities: ['completion', 'tools', 'thinking'], model_info: {} });
  }
  const body = JSON.parse(String(init?.body)) as Asked;
  // The question whether it stopped too early. "Done." answers that too.
  const checking = body.messages[0]?.content.startsWith('You check whether');
  if (!checking) {
    asked.push(body);
    await hold;
  }
  const {
    thinking,
    content = '',
    call,
    after,
  } = (!checking && says.shift()) || { content: 'Done.' };
  await after;
  const line = (message: object, more: object = { done: false }) =>
    `${JSON.stringify({ model: 'small', created_at: '2027-01-01T00:00:00Z', message: { role: 'assistant', content: '', ...message }, ...more })}\n`;
  return new Response(
    (thinking ? line({ thinking }) : '') +
      line({ content, ...(call && { tool_calls: [{ function: call }] }) }) +
      line({}, { done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 }),
  );
}

async function start(framework: string) {
  asked = [];
  says = [];
  hold = undefined;
  vi.stubGlobal('fetch', model);
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  runtime = await startRuntime({
    folder,
    packages: found
      .filter((item): item is PluginPackage => 'manifest' in item)
      .filter(({ manifest }) => manifest.type !== 'framework' || manifest.id === framework),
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
  await runtime.learner.setLearning(person(), false);
  await runtime.saveSettings(person(), 'ollama', { think: true });
}
afterEach(async () => {
  await stopRuntime(runtime);
  vi.unstubAllGlobals();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => runtime.scopes.make({ workspaceId: 'home', userId: 'owner' });
/** Hosted runners can be slow. */
const soon = <T>(check: () => T) => vi.waitFor(check, 10_000);
const ended = (jobId: string, status = 'done') =>
  soon(async () => expect(await runtime.jobs.status(person(), jobId)).toBe(status));
const messages = async (chatId: string) =>
  (await runtime.chats.messages(person(), chatId)).items.map(({ text }) => text);

async function say(text: string, more: { chatId?: string; from?: 'channel' } = {}) {
  const [netro] = await (await runtime.plugins.use('agents')).list(person());
  return runtime.jobs.send(person(), {
    agentId: netro!.id,
    text,
    ...(more.chatId && { chatId: more.chatId }),
    ...(more.from && { from: { type: more.from, id: 'x' } }),
  });
}
const trail = async ({ id, chatId }: { id: string; chatId: string }) =>
  soon(async () => {
    const found = (await runtime.trails.inChat('home', chatId))[id]!;
    expect(found.steps.every((step) => step.type !== 'tool' || step.state !== 'doing')).toBe(true);
    return found;
  });
const file = (name: string, text: string): Said => ({
  call: { name: 'write_file', arguments: { name, text } },
});

describe.each(['langgraph', 'strands'])('with %s', (framework) => {
  test('what an agent thought and did is kept with its answer', async () => {
    await start(framework);
    says = [
      { thinking: 'A plan is wanted.', content: 'I will write it.', ...file('plan', '# Plan') },
      { thinking: 'It is there.', content: 'It is ready.' },
    ];
    const job = await say('Write a plan');
    const events: JobEvent[] = [];
    for await (const event of await runtime.jobs.watch(person(), job.id)) events.push(event);
    await ended(job.id);

    expect(events[0]).toMatchObject({ type: 'trail' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'file' }));
    const kept = await trail(job);
    expect(kept.steps).toMatchObject([
      { type: 'thinking', text: 'A plan is wanted.' },
      { type: 'text', text: 'I will write it.' },
      { type: 'tool', action: 'write_file', about: 'plan', state: 'done' },
      { type: 'thinking', text: 'It is there.' },
    ]);
    // The thinking is only shown. It is no part of the answer.
    expect(await messages(job.chatId)).toEqual(['Write a plan', 'It is ready.']);
  });

  test('a file is written again as a new version, and goes with its chat', async () => {
    await start(framework);
    says = [file('plan.md', '# One')];
    const { id, chatId } = await say('Write a plan');
    await ended(id);
    says = [
      { call: { name: 'read_file', arguments: { name: 'plan.md' } } },
      file('PLAN.md', '# Two'),
      file('../../notes.exe', 'x'),
    ];
    await ended((await say('Change it', { chatId })).id);

    expect(
      asked
        .at(-1)!
        .messages.map(({ content }) => content)
        .join('\n'),
    ).toContain('# One');
    expect(asked.at(-1)!.messages.at(-1)!.content).toContain('Only text files');
    const files = await runtime.chatFiles.inChat(person(), chatId);
    expect(files).toMatchObject([
      { name: 'plan.md', version: 1, type: 'text/markdown' },
      { name: 'plan.md', version: 2 },
    ]);
    const parts = await Array.fromAsync(runtime.files.read(person(), files[1]!.id));
    expect(Buffer.concat(parts).toString()).toBe('# Two');

    // Another chat has files of its own.
    await ended((await say('Hi')).id);
    const names = asked.at(-1)!.tools!.map((tool) => tool.function.name);
    expect(names).toContain('write_file');
    expect(names).not.toContain('read_file');

    await runtime.chats.delete(person(), chatId);
    expect(await readdir(folder.files)).toEqual([]);
    expect(await runtime.trails.inChat('home', chatId)).toEqual({});
  });

  test('one who writes from a channel is not offered files they could not see', async () => {
    await start(framework);
    await ended((await say('Hi', { from: 'channel' })).id);
    expect((asked[0]!.tools ?? []).map((tool) => tool.function.name)).not.toContain('write_file');
  });

  test('a new answer takes the place of the last one, once it is complete', async () => {
    await start(framework);
    says = [{ content: 'First.' }];
    const first = await say('Hi');
    await ended(first.id);
    let go = () => {};
    hold = new Promise((resolve) => (go = resolve));
    says = [{ content: 'Second.' }];
    const second = await runtime.jobs.again(person(), first.id);
    expect(await messages(first.chatId)).toEqual(['Hi', 'First.']);
    // Both at once would leave two answers.
    await expect(runtime.jobs.again(person(), first.id)).rejects.toThrow('Only the last');
    go();
    await soon(async () => expect(await messages(first.chatId)).toEqual(['Hi', 'Second.']));
    // It is asked the same, and does not see the answer it replaces.
    expect(
      asked
        .at(-1)!
        .messages.slice(1)
        .map(({ content }) => content),
    ).toEqual(['Hi']);
    await expect(runtime.jobs.again(person(), first.id)).rejects.toThrow('Only the last');
    await ended(second.id);
  });
});

test('someone who looks halfway sees what was done before', async () => {
  await start('langgraph');
  let go = () => {};
  const after = new Promise<void>((resolve) => (go = resolve));
  says = [file('plan.md', '# Plan'), { content: 'Ready.', after }];
  const job = await say('Write a plan');
  await soon(() => expect(asked).toHaveLength(2));
  const events = await runtime.jobs.watch(person(), job.id);
  const [first] = await Array.fromAsync(
    (async function* () {
      for await (const event of events) {
        yield event;
        go();
      }
    })(),
  );
  expect(first).toMatchObject({
    type: 'trail',
    trail: { steps: [{ type: 'tool', action: 'write_file', state: 'done' }] },
  });
});
