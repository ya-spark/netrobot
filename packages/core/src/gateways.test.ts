import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  originals,
} from '@netrobot/core';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const found = await originals();
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter((item): item is PluginPackage => 'manifest' in item),
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const gateways = () => netrobot.plugins.use('gateways');
const agents = () => netrobot.plugins.use('agents');
const toolsOf = async (agentId: string) => {
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId });
  return (await (await gateways()).toolsFor(scope)).map(({ name }) => name);
};

test('Netro starts with a gateway that can search the web, and it stays', async () => {
  const netro = (await netrobot.firstAgent(person()))!;
  const [first, ...others] = await netrobot.gateways.list(person());
  expect(first).toMatchObject({
    name: 'External services',
    isDefault: true,
    tools: [{ pluginId: 'web' }],
  });
  expect(others.every(({ isDefault }) => !isDefault)).toBe(true);
  expect(await toolsOf(netro.id)).toEqual(expect.arrayContaining(['search_web', 'read_page']));

  expect(await netrobot.gateways.default(person())).toBe(first!.id);
  await expect(netrobot.gateways.delete(person(), first!.id)).rejects.toThrow('stays');

  // What the user takes away from Netro does not come back.
  await (await agents()).update(person(), netro.id, { gatewayIds: [] });
  await netrobot.gateways.default(person());
  expect(await toolsOf(netro.id)).toEqual([]);
});

test('one who had a Web gateway keeps it and its key as the default', async () => {
  const signInId = await netrobot.connections.signIn(person(), 'web', { TAVILY_API_KEY: 'k' });
  const tools = [{ pluginId: 'web', signInId }];
  const web = await (await gateways()).save(person(), { name: 'Web', tools });
  await netrobot.firstAgent(person());
  const [first] = await netrobot.gateways.list(person());
  expect(first).toEqual({ id: web.id, name: 'External services', tools, isDefault: true });
});

test('the default gateway from before gets its new name once, and keeps the rest', async () => {
  const signInId = await netrobot.connections.signIn(person(), 'web', { TAVILY_API_KEY: 'k' });
  const id = await netrobot.gateways.default(person());
  const old = { id, name: 'Netro gateway', tools: [{ pluginId: 'web', signInId }] };
  await (await gateways()).save(person(), old);
  const skill = await (
    await agents()
  ).saveSkill(person(), {
    name: 'Daily news',
    description: 'News',
    text: 'Say that the user can give you the "Netro gateway" on the Agents page.',
    files: [],
    madeBy: 'person',
  });
  const first = async () => (await netrobot.gateways.list(person()))[0]!;

  await netrobot.gateways.rename(person());
  expect(await first()).toEqual({ ...old, name: 'External services', isDefault: true });
  const skills = await (await agents()).skills(person());
  expect(skills.find((one) => one.id === skill.id)).toEqual({
    ...skill,
    text: 'Say that the user can give you the "External services" gateway on the Agents page.',
  });

  // A name the user gives it afterwards stays, also the old one.
  await (await gateways()).save(person(), old);
  await netrobot.gateways.rename(person());
  expect((await first()).name).toBe('Netro gateway');
});

test('a default gateway with a name of the user keeps it', async () => {
  const id = await netrobot.gateways.default(person());
  await (await gateways()).save(person(), { id, name: 'My tools', tools: [] });
  await netrobot.gateways.rename(person());
  expect((await netrobot.gateways.list(person()))[0]!.name).toBe('My tools');
});

test('a new search key reaches every gateway with web tools', async () => {
  await netrobot.gateways.default(person());
  const tools = [{ pluginId: 'web' }];
  await (await gateways()).save(person(), { name: 'Other', tools });
  await netrobot.connections.setKey(person(), 'web', 'one');
  await netrobot.connections.setKey(person(), 'web', 'two');
  const used = (await netrobot.gateways.list(person())).map((one) => one.tools[0]!.signInId!);
  expect(used).toHaveLength(2);
  for (const id of used) {
    expect(await netrobot.connections.keys('web', id)).toEqual({ TAVILY_API_KEY: 'two' });
  }
});

test('an agent uses the tools of a loaded tool pack through any of its gateways', async () => {
  const at = new URL('../test-plugins/good/tools/example-tools/', import.meta.url);
  const text = async (name: string) => readFile(new URL(name, at), 'utf8');
  const manifest = { ...JSON.parse(await text('netro.plugin.json')), id: 'my-pack' };
  // On its own disk it has no libraries, so it is given the way to this one's.
  const library = (name: string) => import.meta.resolve(name);
  const code = (await text('server.mjs')).replaceAll(
    /from '(@modelcontextprotocol\/[^']+|zod)'/g,
    (_, name: string) => `from '${library(name)}'`,
  );
  const zip = zipSync({
    'netro.plugin.json': strToU8(JSON.stringify(manifest)),
    'server.mjs': strToU8(code),
  });
  const read = await netrobot.library.fromFile(person(), zip);
  await netrobot.library.add(person(), read.token);
  const listed = await netrobot.connections.list(person());
  expect(listed.find(({ id }) => id === 'my-pack')).toMatchObject({ added: false });

  const usual = await netrobot.gateways.default(person());
  const { id } = await (
    await gateways()
  ).save(person(), { name: 'Mine', tools: [{ pluginId: 'my-pack' }] });
  const agent = await (
    await agents()
  ).create(person(), {
    name: 'Helper',
    role: '',
    instructions: 'Help.',
    gatewayIds: [usual, id],
    skillIds: [],
  });
  expect(await toolsOf(agent.id)).toEqual(expect.arrayContaining(['search_web', 'echo']));

  await netrobot.library.remove(person(), 'my-pack');
  expect(await toolsOf(agent.id)).not.toContain('echo');
});

test('n8n gets a gateway of its own, which an agent can have beside ours', async () => {
  const main = (await netrobot.firstAgent(person()))!;
  const add = (url: string) =>
    netrobot.gateways.addOther(person(), {
      otherGateway: 'n8n',
      name: 'n8n',
      url,
      agentIds: [main.id],
    });
  const names = async () => (await netrobot.gateways.list(person())).map(({ name }) => name);
  await expect(add('not an address')).rejects.toMatchObject({ code: 'invalid' });
  expect(await names()).not.toContain('n8n');

  const { id, serverId } = await add('http://127.0.0.1:9');
  const linked = (await (await agents()).get(person(), main.id))!.gatewayIds;
  expect(linked).toEqual(expect.arrayContaining([await netrobot.gateways.default(person()), id]));
  const listed = (await netrobot.connections.list(person())).find((one) => one.id === serverId);
  expect(listed).toMatchObject({
    otherGateway: 'n8n',
    description: 'http://127.0.0.1:9/mcp-server/http',
  });

  await netrobot.gateways.removeServer(person(), serverId);
  expect(await names()).not.toContain('n8n');
  expect(await names()).toContain('External services');
});

test('what a website says goes through a reader, as it was written by others', () => {
  expect(netrobot.connections.untrusted('read-website', 'read_website')).toBe(true);
  expect(netrobot.connections.untrusted('mine', 'add')).toBe(false);
});
