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

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const packages = async (path: string) => {
    const root = fileURLToPath(new URL(path, import.meta.url));
    const found = await readPackages(root, { bundled: true, version: '0.5.0' });
    return found.filter((item): item is PluginPackage => 'manifest' in item);
  };
  const ours = ['framework', 'memory'];
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter((i) => !ours.includes(i.manifest.type)),
      ...(await packages('../../../plugins/')).filter((i) => ours.includes(i.manifest.type)),
    ],
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const remembered = async () =>
  (await (await netrobot.plugins.use('memory')).list(person(), {})).items;

/** The test model says the message back, so the message is also what it "finds" to keep. */
async function say(text: string) {
  const agents = await netrobot.plugins.use('agents');
  const [existing] = await agents.list(person());
  const agent =
    existing ??
    (await agents.create(person(), {
      name: 'Helper',
      role: '',
      instructions: 'Help.',
      model: { pluginId: 'example-models', model: 'echo' },
      gatewayIds: [],
      skillIds: [],
    }));
  if (!agent.model) {
    await agents.update(person(), agent.id, {
      model: { pluginId: 'example-models', model: 'echo' },
    });
  }
  const job = await netrobot.jobs.send(person(), { agentId: agent.id, text });
  await vi.waitFor(
    async () => expect(await netrobot.jobs.status(person(), job.id)).toBe('done'),
    10_000,
  );
  return { agentId: agent.id, ...job };
}

test('something said in one chat is remembered, with where it came from', async () => {
  const job = await say('[{"text": "Likes green tea", "about": "user", "sensitive": false}]');
  await vi.waitFor(async () => expect(await remembered()).toHaveLength(1), 10_000);
  expect(await remembered()).toMatchObject([
    { text: 'Likes green tea', layer: 'user', source: { id: `${job.agentId}/${job.chatId}` } },
  ]);
  const memory = await netrobot.plugins.use('memory');
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: job.agentId });
  expect(await memory.recall(scope, 'my usual drink', 5)).toMatchObject([
    { text: 'Likes green tea' },
  ]);
});

test('something sensitive is saved only after a yes', async () => {
  await say('[{"text": "Has asthma", "about": "user", "sensitive": true}]');
  await vi.waitFor(
    async () => expect(await netrobot.learner.waiting(person())).toHaveLength(1),
    10_000,
  );
  expect(await remembered()).toEqual([]);
  const [waiting] = await netrobot.learner.waiting(person());
  await netrobot.learner.answer(person(), waiting!.id, true);
  expect(await remembered()).toMatchObject([{ text: 'Has asthma', sensitive: true }]);
  expect(await netrobot.learner.waiting(person())).toEqual([]);
});

test('nothing is saved once learning is turned off', async () => {
  await netrobot.learner.setLearning(person(), false);
  await say('[{"text": "Likes green tea", "about": "user"}]');
  await netrobot.learner.stop();
  expect(await remembered()).toEqual([]);
});
