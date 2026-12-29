import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataFolder, NetroBot, type PluginPackage, readPackages } from '@netrobot/core';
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

test('the first agent is made once, with the agents NetroBot comes with', async () => {
  const plugins = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(plugins, { bundled: true, version: '0.5.0' });
  const packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  const bot = await NetroBot.start({ folder: dataFolder(root), packages });
  netrobot = bot;
  const person = bot.scopes.make({ workspaceId: 'home', userId: 'owner' });
  const agent = await bot.firstAgent(person);
  expect(agent).toMatchObject({ name: 'Netro', role: 'Main assistant' });
  await (await bot.plugins.use('agents')).delete(person, agent!.id);
  expect(await bot.firstAgent(person)).toBeUndefined();
  expect(await (await bot.plugins.use('agents')).list(person)).toEqual([]);
});
