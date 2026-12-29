import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dataFolder,
  NetroBot,
  openDatabase,
  type PluginPackage,
  readPackages,
} from '@netrobot/core';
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
  const plugins = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(plugins, { bundled: true, version: '0.5.0' });
  const packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  const bot = await NetroBot.start({ folder: dataFolder(root), packages });
  netrobot = bot;
  const person = bot.scopes.make({ workspaceId: 'home', userId: 'owner' });
  return { bot, person };
}

test('the first agent is made once, with the agents NetroBot comes with', async () => {
  const { bot, person } = await start();
  const agent = await bot.firstAgent(person);
  expect(agent).toMatchObject({ name: 'Netro Assistant', role: 'Main assistant' });
  await (await bot.plugins.use('agents')).delete(person, agent!.id);
  expect(await bot.firstAgent(person)).toBeUndefined();
  expect(await (await bot.plugins.use('agents')).list(person)).toEqual([]);
});

test('an assistant from before gets the new name, once', async () => {
  const { bot, person } = await start();
  const agents = await bot.plugins.use('agents');
  const { id } = (await bot.firstAgent(person))!;
  const name = async () => (await agents.get(person, id))?.name;

  // As an older version left it.
  const db = await openDatabase(dataFolder(root).database);
  await db.deleteFrom('options').where('name', '=', 'mainRenamed').execute();
  await db.destroy();
  await agents.update(person, id, { name: 'Netro' });
  await bot.main.rename(person);
  expect(await name()).toBe('Netro Assistant');

  await agents.update(person, id, { name: 'Netro' });
  await bot.main.rename(person);
  expect(await name()).toBe('Netro');
});
