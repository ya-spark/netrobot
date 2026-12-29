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
let netrobot: NetroBot | undefined;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
});
afterEach(async () => {
  await netrobot?.stop();
  netrobot = undefined;
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

async function packages(path: string): Promise<PluginPackage[]> {
  const root = fileURLToPath(new URL(path, import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  return found.filter((item): item is PluginPackage => 'manifest' in item);
}

/** The test plugins, with the runtime that NetroBot comes with. */
async function start() {
  const items = [
    ...(await packages('../test-plugins/good/')).filter((i) => i.manifest.type !== 'framework'),
    ...(await packages('../../../plugins/')).filter((i) => i.manifest.type === 'framework'),
  ];
  await netrobot?.stop();
  netrobot = await NetroBot.start({ folder, packages: items });
  return netrobot;
}

async function setup() {
  const bot = await start();
  const person = () => netrobot!.scopes.make({ workspaceId: 'home', userId: 'owner' });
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
    vi.waitFor(async () => expect(await netrobot!.jobs.status(person(), jobId)).toBe(status), 5000);
  const replies = async (chatId: string) =>
    (await netrobot!.chats.messages(person(), chatId)).items
      .filter(({ from }) => from === 'agent')
      .map(({ text }) => text);
  return { person, agentId: agent.id, echo, becomes, replies };
}

test('an approval and the chat both carry on after a restart', async () => {
  const { person, agentId, echo, becomes, replies } = await setup();
  const job = await netrobot!.jobs.send(person(), { agentId, text: `use ${echo}` });
  await becomes(job.id, 'waiting');

  await start();
  const [waiting] = await netrobot!.gate.waiting(person());
  await netrobot!.gate.answer(person(), waiting!.approvalId, 'allow');
  await becomes(job.id, 'done');
  expect(await replies(job.chatId)).toEqual([`You said: use ${echo}`]);

  await start();
  const next = await netrobot!.jobs.send(person(), { agentId, chatId: job.chatId, text: 'again' });
  await becomes(next.id, 'done');
  expect(await replies(job.chatId)).toEqual([`You said: use ${echo}`, 'You said: again']);
}, 20_000);

test('the first agent is made once, with the agents NetroBot comes with', async () => {
  const bot = await NetroBot.start({ folder, packages: await packages('../../../plugins/') });
  netrobot = bot;
  const person = bot.scopes.make({ workspaceId: 'home', userId: 'owner' });
  const agent = await bot.firstAgent(person);
  expect(agent).toMatchObject({ name: 'Netro', role: 'Main assistant' });
  await (await bot.plugins.use('agents')).delete(person, agent!.id);
  expect(await bot.firstAgent(person)).toBeUndefined();
  expect(await (await bot.plugins.use('agents')).list(person)).toEqual([]);
});

test('two messages sent quickly to one chat are answered in order', async () => {
  const { person, agentId, becomes, replies } = await setup();
  const first = await netrobot!.jobs.send(person(), { agentId, text: 'slowly one two three' });
  const second = await netrobot!.jobs.send(person(), {
    agentId,
    chatId: first.chatId,
    text: 'four',
    from: { type: 'channel', id: 'somewhere' },
  });
  await becomes(second.id, 'done');
  expect(await replies(first.chatId)).toEqual(['You said: slowly one two three', 'You said: four']);
});

test('a job cut off by stopping NetroBot is finished at the next start', async () => {
  const { person, agentId, becomes, replies } = await setup();
  const text = `slowly ${'word '.repeat(60)}`;
  const job = await netrobot!.jobs.send(person(), { agentId, text });
  await becomes(job.id, 'running');
  await start();
  await becomes(job.id, 'done');
  expect(await replies(job.chatId)).toEqual([`You said: ${text}`]);
}, 20_000);

test('Pause everything holds a running job and refuses new ones, until Resume', async () => {
  const { person, agentId, becomes, replies } = await setup();
  const text = `slowly ${'word '.repeat(60)}`;
  const job = await netrobot!.jobs.send(person(), { agentId, text });
  await becomes(job.id, 'running');
  await netrobot!.pauseEverything(person(), true);
  await becomes(job.id, 'paused');
  await expect(netrobot!.jobs.send(person(), { agentId, text: 'more' })).rejects.toThrow('paused');
  await expect(netrobot!.jobs.resume(person(), job.id)).rejects.toThrow('paused');

  await start();
  expect(await netrobot!.jobs.status(person(), job.id)).toBe('paused');
  await netrobot!.pauseEverything(person(), false);
  await becomes(job.id, 'done');
  expect(await replies(job.chatId)).toHaveLength(1);
}, 20_000);

test('a chat carries on after changing from LangGraph to Strands and back', async () => {
  const { person, agentId, echo, becomes, replies } = await setup();
  const first = await netrobot!.jobs.send(person(), { agentId, text: 'hello' });
  await becomes(first.id, 'done');
  const waiting = await netrobot!.jobs.send(person(), {
    agentId,
    chatId: first.chatId,
    text: `use ${echo}`,
  });
  await becomes(waiting.id, 'waiting');

  const { others } = await netrobot!.library.shelf(person());
  expect(others).toContainEqual({ id: 'strands', name: 'Strands', type: 'framework' });
  const change = await netrobot!.library.plan(person(), 'strands');
  expect(change).toMatchObject({ replaces: 'LangGraph', jobs: [`use ${echo}`] });
  await expect(netrobot!.library.use(person(), 'strands')).rejects.toThrow('not finished');
  await netrobot!.library.use(person(), 'strands', { stopJobs: true });

  const next = await netrobot!.jobs.send(person(), { agentId, chatId: first.chatId, text: 'on' });
  await becomes(next.id, 'done');
  await netrobot!.library.goBack(person(), 'framework');
  const last = await netrobot!.jobs.send(person(), { agentId, chatId: first.chatId, text: 'back' });
  await becomes(last.id, 'done');
  expect(await replies(first.chatId)).toEqual([
    'You said: hello',
    'You said: on',
    'You said: back',
  ]);
}, 20_000);
