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
let netrobot: NetroBot;

async function start() {
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter((item): item is PluginPackage => 'manifest' in item),
  });
}
beforeEach(async () => {
  vi.stubGlobal('fetch', async (url: string | URL | Request) =>
    String(url instanceof Request ? url.url : url).endsWith('/api/tags')
      ? Response.json({ models: [{ name: 'small', model: 'small', size: 1, details: {} }] })
      : Response.json({ capabilities: ['completion', 'tools'], model_info: {} }),
  );
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  await start();
  await netrobot.firstAgent(person());
});
afterEach(async () => {
  await netrobot.stop();
  vi.unstubAllGlobals();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const agents = () => netrobot.plugins.use('agents');
const skills = async () => (await agents()).skills(person());
const netro = async () =>
  (await (await agents()).list(person())).find(({ name }) => name === 'Netro Assistant')!;

test('setup gives Netro the starter skills, the web, and daily news switched off', async () => {
  expect(await skills()).toEqual([]);
  await netrobot.finishSetup(person(), 'ollama', 'Australia/Sydney');
  const all = await skills();
  expect(all.map(({ name }) => name)).toEqual(
    expect.arrayContaining(['Daily news', 'Resume writer']),
  );
  const agent = await netro();
  expect([...agent.skillIds].sort()).toEqual(all.map(({ id }) => id).sort());
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: agent.id });
  const tools = await (await netrobot.plugins.use('gateways')).toolsFor(scope);
  expect(tools.map(({ name }) => name)).toEqual(
    expect.arrayContaining(['search_web', 'read_page', 'list_agents']),
  );
  const [schedule, ...others] = await netrobot.scheduler.list(person());
  expect(others).toEqual([]);
  expect(schedule!.rule).toMatchObject({
    name: 'Daily news',
    on: { timeZone: 'Australia/Sydney' },
    start: { agentId: agent.id },
    paused: true,
  });
});

test('a skill the user changed or deleted stays so, also after a restart', async () => {
  await netrobot.finishSetup(person(), 'ollama');
  const all = await skills();
  const news = all.find(({ name }) => name === 'Daily news')!;
  const resume = all.find(({ name }) => name === 'Resume writer')!;
  await netrobot.skills.delete(person(), news.id);
  await netrobot.skills.add(person(), { ...resume, text: 'My own way.' }, [(await netro()).id]);
  await netrobot.stop();
  await start();
  await netrobot.starterSkills(person());
  const now = await skills();
  expect(now).toHaveLength(all.length - 1);
  expect(now.find(({ id }) => id === resume.id)!.text).toBe('My own way.');

  // Netro made again gets what is left.
  await (await agents()).delete(person(), (await netro()).id);
  await netrobot.main.make(person());
  expect((await netro()).skillIds).toHaveLength(now.length);
});

test('one who set up earlier gets the skills, but no agent gets more access', async () => {
  const list = await agents();
  const { id, gatewayIds } = await netro();
  await list.update(person(), id, { gatewayIds: gatewayIds.slice(0, 1) });
  const own = { name: 'Resume writer', description: '', text: 'Mine.', files: [] };
  await netrobot.skills.add(person(), own, []);
  await netrobot.finishSetup(person(), 'ollama');
  expect((await netro()).gatewayIds).toHaveLength(1);
  const resumes = (await skills()).filter(({ name }) => name === 'Resume writer');
  expect(resumes.map(({ text }) => text)).toEqual(['Mine.']);
});
