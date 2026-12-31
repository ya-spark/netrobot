import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  originals,
} from '@netrobot/core';
import type { AgentPack } from '@netrobot/api';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
const repo = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const found = await originals();
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter(
      (item): item is PluginPackage =>
        'manifest' in item &&
        ['agents', 'automation', 'gateways', 'models'].includes(item.manifest.type),
    ),
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const model = { pluginId: 'openai', model: 'auto' };
/** As the page does it, when the person changes nothing. */
const add = async ({ name, role, prompt, schedule }: AgentPack) => {
  const { id } = await netrobot.newAgents.make(person(), {
    ...{
      name,
      role,
      instructions: prompt,
      model,
      gatewayIds: [],
      libraryIds: [],
      memoryIds: ['shared'],
    },
    ...(schedule && { schedule: { ...schedule, timeZone: 'Australia/Sydney' } }),
  });
  return id;
};

test('the Study tracker is added with no tools, and its schedule off', async () => {
  const bytes = await readFile(repo('community/agents/study-tracker/AGENT.md'));
  const pack = await netrobot.packs.fromFile(person(), 'AGENT.md', bytes);
  expect(pack).toMatchObject({ name: 'Study tracker', warnings: [], tools: [] });
  const id = await add(pack);
  const agents = await netrobot.plugins.use('agents');
  expect(await agents.get(person(), id)).toMatchObject({ gatewayIds: [], skillIds: [] });
  const [schedule] = await netrobot.scheduler.list(person());
  expect(schedule!.rule).toMatchObject({ paused: true, name: 'Study tracker' });
});

test('a package asks for tools but is given none, and saving it keeps what is private out', async () => {
  const text = `---
name: Helper
role: Helps
tools: [gmail]
permissions: all
---
Help.`;
  const pack = await netrobot.packs.fromFile(person(), 'AGENT.md', strToU8(text));
  expect(pack.tools).toEqual([{ id: 'gmail', name: 'gmail', here: false }]);
  const id = await add(pack);
  const gateways = await netrobot.plugins.use('gateways');
  expect(await gateways.list(person())).toEqual([]);
  await netrobot.connections.signIn(person(), 'gmail', { TOKEN: 'planted-key' });

  const saved = await netrobot.packs.save(person(), id);
  const unzipped = unzipSync(saved.zip);
  expect(Object.keys(unzipped).sort()).toEqual(['AGENT.md']);
  expect(saved.files.map((file) => file.text).join()).not.toContain('planted-key');
  const again = await netrobot.packs.fromFile(person(), saved.name, saved.zip);
  expect(again).toMatchObject({ name: 'Helper', role: 'Helps', instructions: 'Help.' });
});

test('skills that come with an agent become part of its instructions', async () => {
  const zip = zipSync({
    'AGENT.md': strToU8('---\nname: Helper\n---\nHelp.'),
    'skills/tidy/SKILL.md': strToU8('---\nname: tidy\ndescription: Tidies\n---\nTidy up.'),
  });
  const pack = await netrobot.packs.fromFile(person(), 'helper.zip', zip);
  const id = await add(pack);
  const agents = await netrobot.plugins.use('agents');
  expect(await agents.get(person(), id)).toMatchObject({
    instructions: 'Help.\n\n# tidy\n\nTidies\n\nTidy up.',
    skillIds: [],
  });
  expect(await agents.skills(person())).toEqual([]);
});

test('every agent in the catalogue can be added as it is', async () => {
  const all = await netrobot.packs.catalogue(person());
  expect(all.map(({ id }) => id)).toEqual(
    expect.arrayContaining(['property-research', 'study-tracker']),
  );
  expect(all.length).toBeGreaterThanOrEqual(5);
  for (const { id, pack } of all) {
    expect(pack, id).toMatchObject({ warnings: [], author: expect.any(String) });
    expect(pack.about, id).toBeTruthy();
    await add(pack);
  }
  const homes = all.find(({ id }) => id === 'property-research')!.pack;
  expect(homes.settings.map(({ id }) => id)).toEqual(expect.arrayContaining(['city', 'budget']));
});

test('what an agent asks for is kept in its instructions, and only what is well written', async () => {
  const text = `---
name: Homes
settings:
  - { id: city, label: City, help: Where to look }
  - { id: budget, label: Budget, type: number, value: 800000 }
  - { id: kind, label: Kind, type: choice, options: [House, Flat] }
  - { label: No id }
  - nonsense
---
Look.`;
  const pack = await netrobot.packs.fromFile(person(), 'AGENT.md', strToU8(text));
  expect(pack.settings).toEqual([
    { id: 'city', label: 'City', type: 'text', help: 'Where to look' },
    { id: 'budget', label: 'Budget', type: 'number', value: '800000' },
    { id: 'kind', label: 'Kind', type: 'choice', options: ['House', 'Flat'] },
  ]);
  const agent = await netrobot.newAgents.make(person(), {
    ...{ name: 'Homes', role: '', instructions: pack.prompt, model },
    ...{ gatewayIds: [], libraryIds: [], memoryIds: ['own'], newMemory: 'House hunt' },
    settings: [
      { label: 'City', value: 'Brisbane' },
      { label: 'Budget', value: ' ' },
    ],
  });
  expect(agent.instructions).toBe('Look.\n\n# Settings\n\n- City: Brisbane');
  const place = (await netrobot.memories.list(person())).find(({ name }) => name === 'House hunt')!;
  const agents = await netrobot.plugins.use('agents');
  expect((await agents.get(person(), agent.id))!.memoryIds).toEqual(['own', place.id]);
});

test('an agent whose schedule cannot be saved is not left half made', async () => {
  const agents = await netrobot.plugins.use('agents');
  const before = (await agents.list(person())).length;
  const made = netrobot.newAgents.make(person(), {
    ...{
      name: 'Broken',
      role: '',
      instructions: 'x',
      model,
      gatewayIds: [],
      libraryIds: [],
      memoryIds: [],
    },
    schedule: { cron: 'never', task: 'x', timeZone: 'UTC' },
  });
  await expect(made).rejects.toThrow();
  expect(await agents.list(person())).toHaveLength(before);
});
