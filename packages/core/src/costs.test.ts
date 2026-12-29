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
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter((i) => i.manifest.type !== 'framework'),
      ...(await packages('../../../plugins/')).filter((i) => i.manifest.type === 'framework'),
    ],
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });

async function agent(name: string) {
  const agents = await netrobot.plugins.use('agents');
  const made = await agents.create(person(), {
    name,
    role: '',
    instructions: 'Help.',
    model: { pluginId: 'example-models', model: 'echo' },
    gatewayIds: [],
    skillIds: [],
  });
  return made.id;
}

async function ask(agentId: string, status: string) {
  const job = await netrobot.jobs.send(person(), { agentId, text: 'hello there' });
  await vi.waitFor(
    async () => expect(await netrobot.jobs.status(person(), job.id)).toBe(status),
    5000,
  );
  return job;
}

/** A price high enough that one request passes a limit of a dollar. */
const costly = () =>
  netrobot.costs.setPrice(person(), 'example-models', 'echo', { input: 1e6, output: 0 });

test('a job stops at the limit, and carries on once it is raised', async () => {
  const helper = await agent('Helper');
  await costly();
  await netrobot.costs.setCap(person(), 1);
  await ask(helper, 'done');

  const job = await ask(helper, 'failed');
  const steps = await Array.fromAsync(await netrobot.jobs.watch(person(), job.id));
  expect(steps).toEqual([
    { type: 'trail', trail: expect.objectContaining({ steps: [] }), text: '' },
    { type: 'error', retry: false, message: expect.stringContaining('limit of $1.00') },
  ]);

  await netrobot.costs.setCap(person(), 1e6);
  await netrobot.jobs.retry(person(), job.id);
  await vi.waitFor(
    async () => expect(await netrobot.jobs.status(person(), job.id)).toBe('done'),
    10_000,
  );
});

test("each agent's costs add up to the total", async () => {
  const [first, second] = [await agent('First'), await agent('Second')];
  await costly();
  await ask(first, 'done');
  await ask(second, 'done');
  await ask(second, 'done');

  const { total, agents, uncounted } = await netrobot.costs.summary(person());
  const of = (id: string) => agents.find(({ agentId }) => agentId === id)!.cost;
  expect(of(second)).toBeGreaterThan(of(first));
  expect(of(first) + of(second)).toBeCloseTo(total);
  expect(uncounted).toEqual([]);
});

test('a model on this computer costs nothing, and is never stopped', async () => {
  const helper = await agent('Helper');
  await netrobot.costs.setCap(person(), 0);
  await ask(helper, 'done');
  expect((await netrobot.costs.summary(person())).total).toBe(0);
});

test('only a person can change the limit', async () => {
  const own = netrobot.scopes.make({ workspaceId: 'home', agentId: 'a' });
  await expect(netrobot.costs.setCap(own, 100)).rejects.toMatchObject({ code: 'not_allowed' });
});

test('one task stops to ask at its own limit, and may spend as much again when told', async () => {
  const helper = await agent('Helper');
  expect((await netrobot.costs.summary(person())).jobCap).toBe(1);
  await costly();
  await netrobot.costs.setJobCap(person(), 0);
  const job = await ask(helper, 'failed');
  const steps = await Array.fromAsync(await netrobot.jobs.watch(person(), job.id));
  expect(steps).toEqual([
    { type: 'trail', trail: expect.objectContaining({ steps: [] }), text: '' },
    { type: 'error', retry: false, message: expect.stringContaining('stopped to check with you') },
  ]);

  // A schedule that tries again by itself does not say yes for the person.
  await netrobot.costs.setJobCap(person(), 1);
  const own = netrobot.scopes.make({ workspaceId: 'home', agentId: helper, jobId: job.id });
  const models = await netrobot.plugins.use('models');
  const spend = async () => {
    const messages = [{ role: 'user' as const, text: 'hello' }];
    const request = { model: 'echo', messages, tools: [] };
    await Array.fromAsync(netrobot.costs.meter('example-models', models).run(own, request));
  };
  await spend();
  await expect(spend()).rejects.toMatchObject({ code: 'not_allowed' });
  await netrobot.jobs.retry(person(), job.id, 'schedule');
  await vi.waitFor(
    async () => expect(await netrobot.jobs.status(person(), job.id)).toBe('failed'),
    10_000,
  );
  await netrobot.jobs.retry(person(), job.id);
  await vi.waitFor(
    async () => expect(await netrobot.jobs.status(person(), job.id)).toBe('done'),
    10_000,
  );

  await netrobot.costs.setJobCap(person(), null);
  expect((await netrobot.costs.summary(person())).jobCap).toBe(null);
  await spend();
  await spend();
});
