import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataFolder, NetroBot, originals, type PluginPackage } from '@netrobot/core';
import { afterEach, beforeEach, expect, test } from 'vitest';

let root: string;
let netrobot: NetroBot | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-'));
});
afterEach(async () => {
  await netrobot?.stop();
  await rm(root, { recursive: true, maxRetries: 5 });
});

async function start() {
  const found = await originals();
  const packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  const bot = await NetroBot.start({ folder: dataFolder(root), packages });
  netrobot = bot;
  const person = bot.scopes.make({ workspaceId: 'home', userId: 'owner' });
  return { bot, person };
}

const agent = { role: '', instructions: 'Help.', gatewayIds: [], skillIds: [] };

test('Netro is made with the agents NetroBot comes with, and again if it is missing', async () => {
  const { bot, person } = await start();
  const agents = await bot.plugins.use('agents');
  const first = (await bot.firstAgent(person))!;
  expect(first).toMatchObject({ name: 'Netro', role: 'Main assistant' });
  expect(await bot.firstAgent(person)).toBeUndefined();
  expect(await agents.list(person)).toHaveLength(1);

  // As an older version let the user do. It gets the AI model that the others have.
  const model = { pluginId: 'ollama', model: 'small' };
  await agents.create(person, { ...agent, name: 'Other', model });
  await agents.delete(person, first.id);
  expect(await bot.firstAgent(person)).toMatchObject({ name: 'Netro', model });
  expect(await agents.list(person)).toHaveLength(2);
});

test('Netro keeps its name and cannot be deleted, not even by itself', async () => {
  const { bot, person } = await start();
  const { id } = (await bot.firstAgent(person))!;
  await expect(bot.team.delete(person, id)).rejects.toThrow('Netro cannot be deleted');
  await expect(bot.team.update(person, id, { name: 'Max' })).rejects.toThrow('keeps its name');
  const self = bot.scopes.make({ workspaceId: 'home', agentId: id });
  await expect(bot.changes.ask(self, { type: 'agent.delete', agentId: id })).rejects.toThrow(
    'Netro cannot be deleted',
  );
  // Everything else about it can change.
  await bot.team.update(person, id, { name: 'Netro', instructions: 'Be brief.' });
  expect(await bot.main.find(person)).toMatchObject({ id, instructions: 'Be brief.' });
});

test('what an older version left is put right on start, and nothing is lost', async () => {
  const { bot, person } = await start();
  const agents = await bot.plugins.use('agents');
  const { id } = (await bot.firstAgent(person))!;
  await agents.update(person, id, { name: 'Max' });
  const skill = await agents.saveSkill(person, {
    name: 'Invoices',
    description: 'Writes invoices',
    text: '---\nname: Invoices\n---\nAsk for the amount.',
    files: [{ path: 'rates.md', text: 'Ten an hour.' }],
    madeBy: 'person',
  });
  const old = await agents.create(person, {
    ...agent,
    name: 'Books',
    skillIds: [skill.id],
    memoryIds: ['own', id],
  });

  await bot.firstAgent(person);
  await bot.firstAgent(person);
  expect((await bot.main.find(person))!.name).toBe('Netro');
  expect(await agents.get(person, old.id)).toMatchObject({
    instructions:
      'Help.\n\n# Invoices\n\nWrites invoices\n\nAsk for the amount.\n\nFile rates.md:\nTen an hour.',
    skillIds: [],
    memoryIds: ['own'],
  });
  expect(await agents.skills(person)).toHaveLength(1);
});

test('only Netro has skills, and no other agent can use its memory', async () => {
  const { bot, person } = await start();
  const { id } = (await bot.firstAgent(person))!;
  const { team, memories } = bot;
  await expect(team.create(person, { name: 'A', skillIds: ['x'] })).rejects.toThrow(
    'Only Netro has skills',
  );
  await expect(team.create(person, { name: 'A', memoryIds: [id] })).rejects.toThrow('own memory');
  const other = await team.create(person, { name: 'A' });
  await expect(team.update(person, other.id, { memoryIds: [id] })).rejects.toThrow('own memory');
  await expect(team.assign(person, id, [other.id])).rejects.toThrow('own memory');

  // Netro sees all of them, also those added later.
  const client = await team.addMemory(person, 'Client');
  const users = async (place: string) =>
    (await memories.list(person)).find((one) => one.id === place)!.agentIds;
  expect(await users(client)).toEqual([id]);
  expect((await users(other.id)).sort()).toEqual([id, other.id].sort());
  expect(await users(id)).toEqual([id]);

  await team.assign(person, client, [other.id]);
  expect((await users(client)).sort()).toEqual([id, other.id].sort());
  await team.assign(person, other.id, []);
  await team.assign(person, client, []);
  expect(await users(client)).toEqual([id]);
  expect(await users(other.id)).toEqual([id]);
  await team.assign(person, other.id, [other.id]);
  expect(await users(other.id)).toContain(other.id);
});
