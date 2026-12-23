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
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter((i) => i.manifest.type !== 'gateways'),
      ...(await packages('../../../plugins/')).filter((i) => i.manifest.type === 'gateways'),
    ],
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const server = fileURLToPath(
  new URL('../test-plugins/good/tools/example-tools/server.mjs', import.meta.url),
);

async function agent(name: string, gatewayIds: string[]) {
  const agents = await netrobot.plugins.use('agents');
  const made = await agents.create(person(), {
    name,
    role: '',
    instructions: 'Help.',
    gatewayIds,
    skillIds: [],
  });
  return netrobot.scopes.make({ workspaceId: 'home', agentId: made.id });
}

test('a server the owner adds offers its tools under short names, until removed', async () => {
  const added = { name: 'My server', command: process.execPath, args: [server] };
  const id = await netrobot.connections.add(person(), added);
  expect(id).toBe('my-server');
  const listed = (await netrobot.connections.list(person())).find((item) => item.id === id)!;
  expect(listed).toMatchObject({ added: true, name: 'My server' });
  expect(listed.tools.map(({ name }) => name)).toContain('echo');

  const gateways = await netrobot.plugins.use('gateways');
  const gateway = await gateways.save(person(), { name: 'Mine', tools: [{ pluginId: id }] });
  const linked = await agent('Linked', [gateway.id]);
  expect((await gateways.toolsFor(linked)).map(({ name }) => name)).toContain('echo');
  const other = await agent('Other', []);
  expect(await gateways.toolsFor(other)).toEqual([]);
  await expect(
    gateways.call(other, { id: 'call-1', tool: 'echo', input: { text: 'hi' } }),
  ).rejects.toMatchObject({ code: 'not_allowed' });

  await netrobot.connections.remove(person(), id);
  expect(await gateways.toolsFor(linked)).toEqual([]);
});

test('each gateway reaches only the account it was given', async () => {
  const gateways = await netrobot.plugins.use('gateways');
  const scopes = [];
  for (const name of ['home@example.com', 'work@example.com']) {
    const signInId = await netrobot.connections.signIn(person(), 'example-tools', {
      ACCOUNT: name,
    });
    const gateway = await gateways.save(person(), {
      name,
      tools: [{ pluginId: 'example-tools', signInId }],
    });
    scopes.push([name, await agent(name, [gateway.id])] as const);
  }
  for (const [name, scope] of scopes) {
    const call = { id: `who-${name}`, tool: 'account', input: {} };
    // It does not say it only reads, so a person is asked first.
    const asked = await gateways.call(scope, call).then(
      () => undefined,
      (error: { approvalId: string }) => error.approvalId,
    );
    await netrobot.gate.answer(person(), asked!, 'allow');
    await expect(gateways.call(scope, call)).resolves.toContain(name);
  }
});

test('only a person can change what is connected', async () => {
  const own = netrobot.scopes.make({ workspaceId: 'home', agentId: 'a' });
  await expect(
    netrobot.connections.add(own, { name: 'x', url: 'https://example.com/mcp' }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
});
