import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
import { strToU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
const repo = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const found = await readPackages(repo('plugins/'), { bundled: true, version: '0.5.0' });
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter(
      (item): item is PluginPackage =>
        'manifest' in item && ['agents', 'automation', 'gateways'].includes(item.manifest.type),
    ),
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });

test('the Study tracker is added with no tools, and its schedule off', async () => {
  const bytes = await readFile(repo('community/agents/study-tracker/AGENT.md'));
  const pack = await netrobot.packs.fromFile(person(), 'AGENT.md', bytes);
  expect(pack).toMatchObject({ name: 'Study tracker', warnings: [], tools: [] });
  const id = await netrobot.packs.add(person(), pack, [], 'Australia/Sydney');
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
  const id = await netrobot.packs.add(person(), pack, [], 'UTC');
  const gateways = await netrobot.plugins.use('gateways');
  expect(await gateways.list(person())).toEqual([]);
  await netrobot.skills.add(
    person(),
    { name: 'tidy', description: 'Tidies', text: 'Tidy up.', files: [] },
    [id],
  );
  await netrobot.connections.signIn(person(), 'gmail', { TOKEN: 'planted-key' });

  const saved = await netrobot.packs.save(person(), id);
  const unzipped = unzipSync(saved.zip);
  expect(Object.keys(unzipped).sort()).toEqual(['AGENT.md', 'skills/tidy/SKILL.md']);
  expect(saved.files.map((file) => file.text).join()).not.toContain('planted-key');
  const again = await netrobot.packs.fromFile(person(), saved.name, saved.zip);
  expect(again).toMatchObject({ name: 'Helper', role: 'Helps', instructions: 'Help.' });
  expect(again.skills.map(({ name }) => name)).toEqual(['tidy']);
});
