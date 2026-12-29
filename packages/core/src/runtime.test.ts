import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  type NetroRuntime,
  type PluginPackage,
  readPackages,
} from '@netrobot/core/runtime';
import type { Scope } from '@netrobot/plugin-sdk';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let runtime: NetroRuntime | undefined;

beforeEach(async () => {
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
});
afterEach(async () => {
  await stopRuntime(runtime);
  runtime = undefined;
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

async function packages(name: string, bundled = false): Promise<PluginPackage[]> {
  const root = fileURLToPath(new URL(`../test-plugins/${name}/`, import.meta.url));
  const found = await readPackages(root, { bundled, version: '0.5.0' });
  return found.map((item) => {
    if ('problems' in item) throw new Error(item.problems.join());
    return item;
  });
}

/** Starts, or starts again on the same data. */
async function start(items: PluginPackage[]) {
  await stopRuntime(runtime);
  runtime = await startRuntime({ folder, packages: items, limits: { restartDelays: [0] } });
  const bad = runtime.status().filter(({ state }) => !['active', 'installed'].includes(state));
  expect(bad).toEqual([]);
  return runtime;
}

test.each([true, false])(
  'an agent uses a tool only after a person allows it (bundled: %s)',
  async (bundled) => {
    const items = await packages('good', bundled);
    let bot = await start(items);
    const person = () => bot.scopes.make({ workspaceId: 'home', userId: 'yas' });
    const gateway = await (
      await bot.plugins.use('gateways')
    ).save(person(), { name: 'Everyday', tools: [{ pluginId: 'example-tools' }] });
    const agent = await (
      await bot.plugins.use('agents')
    ).create(person(), {
      name: 'Helper',
      role: '',
      instructions: '',
      gatewayIds: [gateway.id],
      skillIds: [],
    });
    const working = () =>
      bot.scopes.make({ workspaceId: 'home', agentId: agent.id, jobId: 'job-1' });
    const call = async (scope: Scope, text = 'hello') =>
      (await bot.plugins.use('gateways')).call(scope, {
        id: 'call-1',
        tool: `${gateway.id}.example-tools.echo`,
        input: { text },
      });

    await expect(call(working())).rejects.toMatchObject({ code: 'needs_approval' });
    bot = await start(items);
    const [waiting] = await bot.gate.waiting(person());
    expect(waiting!.action).toMatchObject({
      name: 'example-tools.echo',
      effect: 'run',
      details: { text: 'hello' },
    });
    await bot.gate.answer(person(), waiting!.approvalId, 'allow');
    await expect(call(working(), 'something else')).rejects.toThrow('not the same action');

    await bot.pauseEverything(person(), true);
    await expect(call(working())).rejects.toThrow('paused');
    await bot.pauseEverything(person(), false);
    expect(await call(working())).toBe('hello');
    bot = await start(items);
    expect(await call(working())).toBe('hello');

    const { items: entries } = await bot.activity.list(person());
    expect(entries.map(({ result, by }) => [result, by.id])).toEqual([
      ['done', agent.id],
      ['refused', agent.id],
    ]);
  },
  20_000,
);

test('with no safety plugin, a tool cannot be used', async () => {
  const bot = await start(
    (await packages('good')).filter(({ manifest }) => manifest.type !== 'safety'),
  );
  const scope = bot.scopes.make({ workspaceId: 'home', agentId: 'a' });
  const action = { name: 'x', effect: 'read', summary: 'x', details: null, targets: {} } as const;
  const run = vi.fn(async () => 'done');
  await expect(bot.gate.act('any', scope, 'c', action, run)).rejects.toThrow('gave no answer');
  expect(run).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a plugin's data follows its version, forwards and back (bundled: %s)",
  async (bundled) => {
    const [first] = await packages('versions/v1', bundled);
    const [second] = await packages('versions/v2', bundled);
    let bot = await start([first!]);
    const scope = () => bot.scopes.make({ workspaceId: 'home', userId: 'yas' });
    const texts = async () => {
      const { items } = await (await bot.plugins.use('memory')).list(scope(), {});
      return items.map(({ text }) => text);
    };
    await (
      await bot.plugins.use('memory')
    ).save(scope(), {
      text: 'Likes tea',
      layer: 'user',
      ownerId: 'yas',
      source: { type: 'chat', id: 'c' },
      sensitive: false,
    });

    bot = await start([second!]);
    expect(await texts()).toEqual(['Likes tea!']);
    bot = await start([second!]);
    expect(await texts()).toEqual(['Likes tea!']);

    // The older one does not know the newer form, so it must not touch it.
    await stopRuntime(bot);
    bot = runtime = await startRuntime({ folder, packages: [first!] });
    expect(bot.status()).toMatchObject([
      { state: 'failed', problem: expect.stringContaining('saved by a newer version') as string },
    ]);

    const older = { ...second!, manifest: { ...second!.manifest, dataVersion: 1 } };
    bot = await start([older]);
    expect(await texts()).toEqual(['Likes tea']);
    bot = await start([first!]);
    expect(await texts()).toEqual(['Likes tea']);
  },
  20_000,
);

test('what a plugin prints goes to the technical log, without passwords', async () => {
  const items = await packages('good');
  const memory = items.find(({ manifest }) => manifest.type === 'memory')!;
  const bot = await start([memory]);
  const place = { workspaceId: 'home', pluginId: 'example-memory', name: 'key' };
  await bot.secrets.set(place, 'hunter2secret');
  bot.log('info', 'example-memory', 'Signing in with hunter2secret');
  const log = await readFile(join(folder.logs, 'test.log'), 'utf8');
  expect(log).toContain('Signing in with [hidden]');
  expect(log).not.toContain('hunter2');
});
