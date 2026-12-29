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
import { afterEach, beforeEach, expect, test } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let runtime: NetroRuntime;

beforeEach(async () => {
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const packages = async (path: string) => {
    const root = fileURLToPath(new URL(path, import.meta.url));
    const found = await readPackages(root, { bundled: true, version: '0.5.0' });
    return found.filter((item): item is PluginPackage => 'manifest' in item);
  };
  const real = ['gateways', 'safety'];
  runtime = await startRuntime({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter((i) => !real.includes(i.manifest.type)),
      ...(await packages('../../../plugins/')).filter((i) => real.includes(i.manifest.type)),
    ],
  });
});
afterEach(async () => {
  await stopRuntime(runtime);
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => runtime.scopes.make({ workspaceId: 'home', userId: 'owner' });

async function agent(name: string) {
  const gateways = await runtime.plugins.use('gateways');
  const gateway = await gateways.save(person(), {
    name: 'Mine',
    tools: [{ pluginId: 'example-tools' }],
  });
  const agents = await runtime.plugins.use('agents');
  const made = await agents.create(person(), {
    name,
    role: '',
    instructions: 'Help.',
    gatewayIds: [gateway.id],
    skillIds: [],
  });
  const scope = runtime.scopes.make({ workspaceId: 'home', agentId: made.id, jobId: 'job-1' });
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
  const [waiting] = await runtime.rules.waiting(person());
  const [narrowest] = waiting!.suggested;
  expect(narrowest!.text).toBe('Ana may use "echo" from Example tools');
  const { agentId, action, only } = narrowest!;
  await runtime.rules.answer(person(), waiting!.approvalId, 'allow', { agentId, action, only });
  await expect(gateways.call(scope, echo('2'))).resolves.toContain('hi');
  const [entry] = (await runtime.activity.list(person(), {})).items;
  expect(entry!.decidedBy).toMatchObject({ ruleText: 'Ana may use "echo" from Example tools' });
});

test('a changed rule also settles what is waiting', async () => {
  const { scope, gateways } = await agent('Ana');
  await approvalOf(gateways.call(scope, echo('1')));
  await runtime.rules.save(person(), {
    agentId: 'every',
    action: { effect: 'run' },
    only: {},
    answer: 'allow',
  });
  expect(await runtime.rules.waiting(person())).toEqual([]);
  await expect(gateways.call(scope, echo('1'))).resolves.toContain('hi');
});

test('what the person edits is what is done, and only once allowed', async () => {
  const { scope, gateways } = await agent('Ana');
  const approvalId = await approvalOf(gateways.call(scope, echo('1')));
  await runtime.rules.answer(person(), approvalId!, 'allow', undefined, { text: 'changed' });
  await expect(gateways.call(scope, echo('1'))).resolves.toContain('changed');
});

test('a tool an agent may never use is hidden from it and refused', async () => {
  const { id, scope, gateways } = await agent('Ana');
  await runtime.rules.save(person(), {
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
  const id = await runtime.connections.add(person(), {
    name: 'Added',
    command: process.execPath,
    args: [server],
  });
  expect(await runtime.connections.effect(id, 'echo')).toBe('erase');
  await expect(
    runtime.rules.save(person(), {
      agentId: 'every',
      action: { effect: 'erase' },
      only: {},
      answer: 'allow',
    }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
  await runtime.connections.setEffect(person(), id, 'echo', 'read');
  expect(await runtime.connections.effect(id, 'echo')).toBe('read');
});

test('only a person changes the rules', async () => {
  const { scope } = await agent('Ana');
  await expect(
    runtime.rules.save(scope, { agentId: 'every', action: 'x.y', only: {}, answer: 'allow' }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
});
