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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let runtime: NetroRuntime | undefined;

beforeEach(async () => {
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
});
afterEach(async () => {
  await stopRuntime(runtime);
  runtime = undefined;
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

async function packages(path: string): Promise<PluginPackage[]> {
  const root = fileURLToPath(new URL(path, import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  return found.filter((item): item is PluginPackage => 'manifest' in item);
}

/** The test plugins, with the real agent framework. */
async function start() {
  const items = [
    ...(await packages('../test-plugins/good/')).filter((i) => i.manifest.type !== 'framework'),
    ...(await packages('../../../plugins/')).filter((i) => i.manifest.type === 'framework'),
  ];
  await stopRuntime(runtime);
  runtime = await startRuntime({ folder, packages: items });
  return runtime;
}

async function setup() {
  const bot = await start();
  const person = () => runtime!.scopes.make({ workspaceId: 'home', userId: 'owner' });
  const gateway = await (
    await bot.plugins.use('gateways')
  ).save(person(), { name: 'Everyday', tools: [{ pluginId: 'example-tools' }] });
  const agent = await (
    await bot.plugins.use('agents')
  ).create(person(), {
    name: 'Helper',
    role: 'Assistant',
    instructions: 'Help.',
    model: { pluginId: 'example-models', model: 'echo' },
    gatewayIds: [gateway.id],
    skillIds: [],
  });
  const echo = `${gateway.id}.example-tools.echo`;
  const becomes = (jobId: string, status: string) =>
    vi.waitFor(async () => expect(await runtime!.jobs.status(person(), jobId)).toBe(status), 5000);
  const replies = async (chatId: string) =>
    (await runtime!.chats.messages(person(), chatId)).items
      .filter(({ from }) => from === 'agent')
      .map(({ text }) => text);
  return { person, agentId: agent.id, echo, becomes, replies };
}

test('an approval and the chat both carry on after a restart', async () => {
  const { person, agentId, echo, becomes, replies } = await setup();
  const job = await runtime!.jobs.send(person(), { agentId, text: `use ${echo}` });
  await becomes(job.id, 'waiting');

  await start();
  const [waiting] = await runtime!.gate.waiting(person());
  await runtime!.gate.answer(person(), waiting!.approvalId, 'allow');
  await becomes(job.id, 'done');
  expect(await replies(job.chatId)).toEqual([`You said: use ${echo}`]);

  await start();
  const next = await runtime!.jobs.send(person(), { agentId, chatId: job.chatId, text: 'again' });
  await becomes(next.id, 'done');
  expect(await replies(job.chatId)).toEqual([`You said: use ${echo}`, 'You said: again']);
}, 20_000);

test('two messages sent quickly to one chat are answered in order', async () => {
  const { person, agentId, becomes, replies } = await setup();
  const first = await runtime!.jobs.send(person(), { agentId, text: 'slowly one two three' });
  const second = await runtime!.jobs.send(person(), {
    agentId,
    chatId: first.chatId,
    text: 'four',
    from: { type: 'channel', id: 'somewhere' },
  });
  await becomes(second.id, 'done');
  expect(await replies(first.chatId)).toEqual(['You said: slowly one two three', 'You said: four']);
});

test('a job cut off by stopping is finished at the next start', async () => {
  const { person, agentId, becomes, replies } = await setup();
  const text = `slowly ${'word '.repeat(60)}`;
  const job = await runtime!.jobs.send(person(), { agentId, text });
  await becomes(job.id, 'running');
  await start();
  await becomes(job.id, 'done');
  expect(await replies(job.chatId)).toEqual([`You said: ${text}`]);
}, 20_000);

test('Pause everything holds a running job and refuses new ones, until Resume', async () => {
  const { person, agentId, becomes, replies } = await setup();
  const text = `slowly ${'word '.repeat(60)}`;
  const job = await runtime!.jobs.send(person(), { agentId, text });
  await becomes(job.id, 'running');
  await runtime!.pauseEverything(person(), true);
  await becomes(job.id, 'paused');
  await expect(runtime!.jobs.send(person(), { agentId, text: 'more' })).rejects.toThrow('paused');
  await expect(runtime!.jobs.resume(person(), job.id)).rejects.toThrow('paused');

  await start();
  expect(await runtime!.jobs.status(person(), job.id)).toBe('paused');
  await runtime!.pauseEverything(person(), false);
  await becomes(job.id, 'done');
  expect(await replies(job.chatId)).toHaveLength(1);
}, 20_000);

test('a chat carries on after changing from LangGraph to Strands and back', async () => {
  const { person, agentId, echo, becomes, replies } = await setup();
  const first = await runtime!.jobs.send(person(), { agentId, text: 'hello' });
  await becomes(first.id, 'done');
  const waiting = await runtime!.jobs.send(person(), {
    agentId,
    chatId: first.chatId,
    text: `use ${echo}`,
  });
  await becomes(waiting.id, 'waiting');

  const { others } = await runtime!.library.shelf(person());
  expect(others).toContainEqual({ id: 'strands', name: 'Strands', type: 'framework' });
  const change = await runtime!.library.plan(person(), 'strands');
  expect(change).toMatchObject({ replaces: 'LangGraph', jobs: [`use ${echo}`] });
  await expect(runtime!.library.use(person(), 'strands')).rejects.toThrow('not finished');
  await runtime!.library.use(person(), 'strands', { stopJobs: true });

  const next = await runtime!.jobs.send(person(), { agentId, chatId: first.chatId, text: 'on' });
  await becomes(next.id, 'done');
  await runtime!.library.goBack(person(), 'framework');
  const last = await runtime!.jobs.send(person(), { agentId, chatId: first.chatId, text: 'back' });
  await becomes(last.id, 'done');
  expect(await replies(first.chatId)).toEqual([
    'You said: hello',
    'You said: on',
    'You said: back',
  ]);
}, 20_000);
