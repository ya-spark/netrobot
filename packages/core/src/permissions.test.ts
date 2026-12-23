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
import { afterEach, beforeEach, expect, test } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const packages = async (path: string) => {
    const root = fileURLToPath(new URL(path, import.meta.url));
    const found = await readPackages(root, { bundled: true, version: '0.5.0' });
    return found.filter((item): item is PluginPackage => 'manifest' in item);
  };
  const real = ['gateways', 'safety'];
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter((i) => !real.includes(i.manifest.type)),
      ...(await packages('../../../plugins/')).filter((i) => real.includes(i.manifest.type)),
    ],
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });

async function agent(name: string) {
  const gateways = await netrobot.plugins.use('gateways');
  const gateway = await gateways.save(person(), {
    name: 'Mine',
    tools: [{ pluginId: 'example-tools' }],
  });
  const agents = await netrobot.plugins.use('agents');
  const made = await agents.create(person(), {
    name,
    role: '',
    instructions: 'Help.',
    gatewayIds: [gateway.id],
    skillIds: [],
  });
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: made.id, jobId: 'job-1' });
  return { id: made.id, scope, gateways };
}

const echo = (id: string, text = 'hi') => ({ id, tool: 'echo', input: { text } });
const approvalOf = (call: Promise<unknown>) =>
  call.then(
    () => undefined,
    (error: { approvalId: string }) => error.approvalId,
  );

test('allow always saves a rule in plain words, which Activity names', async () => {
  const { scope, gateways } = await agent('Ana');
  expect(await approvalOf(gateways.call(scope, echo('1')))).toBeDefined();
  const [waiting] = await netrobot.rules.waiting(person());
  const [narrowest] = waiting!.suggested;
  expect(narrowest!.text).toBe('Ana may use "echo" from Example tools');
  const { agentId, action, only } = narrowest!;
  await netrobot.rules.answer(person(), waiting!.approvalId, 'allow', { agentId, action, only });
  await expect(gateways.call(scope, echo('2'))).resolves.toContain('hi');
  const [entry] = (await netrobot.activity.list(person(), {})).items;
  expect(entry!.decidedBy).toMatchObject({ ruleText: 'Ana may use "echo" from Example tools' });
});

test('a changed rule also settles what is waiting', async () => {
  const { scope, gateways } = await agent('Ana');
  await approvalOf(gateways.call(scope, echo('1')));
  await netrobot.rules.save(person(), {
    agentId: 'every',
    action: { effect: 'run' },
    only: {},
    answer: 'allow',
  });
  expect(await netrobot.rules.waiting(person())).toEqual([]);
  await expect(gateways.call(scope, echo('1'))).resolves.toContain('hi');
});

test('what the person edits is what is done, and only once allowed', async () => {
  const { scope, gateways } = await agent('Ana');
  const approvalId = await approvalOf(gateways.call(scope, echo('1')));
  await netrobot.rules.answer(person(), approvalId!, 'allow', undefined, { text: 'changed' });
  await expect(gateways.call(scope, echo('1'))).resolves.toContain('changed');
});

test('a tool an agent may never use is hidden from it and refused', async () => {
  const { id, scope, gateways } = await agent('Ana');
  await netrobot.rules.save(person(), {
    agentId: id,
    action: 'example-tools.echo',
    only: {},
    answer: 'deny',
  });
  expect((await gateways.toolsFor(scope)).map(({ name }) => name)).not.toContain('echo');
  await expect(gateways.call(scope, echo('1'))).rejects.toMatchObject({ code: 'not_allowed' });
});

test('a tool of an added server asks every time until the owner says what it does', async () => {
  const server = fileURLToPath(
    new URL('../test-plugins/good/tools/example-tools/server.mjs', import.meta.url),
  );
  const id = await netrobot.connections.add(person(), {
    name: 'Added',
    command: process.execPath,
    args: [server],
  });
  expect(await netrobot.connections.effect(id, 'echo')).toBe('erase');
  await expect(
    netrobot.rules.save(person(), {
      agentId: 'every',
      action: { effect: 'erase' },
      only: {},
      answer: 'allow',
    }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
  await netrobot.connections.setEffect(person(), id, 'echo', 'read');
  expect(await netrobot.connections.effect(id, 'echo')).toBe('read');
});

test('only a person changes the rules', async () => {
  const { scope } = await agent('Ana');
  await expect(
    netrobot.rules.save(scope, { agentId: 'every', action: 'x.y', only: {}, answer: 'allow' }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
});
