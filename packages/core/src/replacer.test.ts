import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  type Limits,
  type NetroRuntime,
  type Plan,
  type PluginPackage,
  readPackages,
} from '@netrobot/core/runtime';
import type { Json, Movable, PluginType } from '@netrobot/plugin-sdk';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let bot: NetroRuntime;

beforeEach(async () => {
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
});
afterEach(async () => {
  await stopRuntime(bot).catch(() => undefined);
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

async function read(name: string, bundled = false): Promise<PluginPackage[]> {
  const root = fileURLToPath(new URL(`../test-plugins/${name}/`, import.meta.url));
  return (await readPackages(root, { bundled, version: '0.5.0' })).map((item) => {
    if ('problems' in item) throw new Error(item.problems.join());
    return item;
  });
}
const [good, originals, others] = await Promise.all([
  read('good'),
  read('good', true),
  read('replace'),
]);

const one = (type: PluginType, from = originals) =>
  from.find(({ manifest }) => manifest.type === type)!;
const named = (id: string) => others.find(({ manifest }) => manifest.id === id)!;
/** The same code under another name, so that it is another plugin. */
const second = (type: PluginType): PluginPackage => {
  const item = one(type, good);
  return { ...item, manifest: { ...item.manifest, id: `second-${type}`, name: `Second ${type}` } };
};

async function start(packages: PluginPackage[], limits: Partial<Limits> = {}, drain?: number) {
  bot = await startRuntime({
    folder,
    packages: [...packages],
    limits: { restartDelays: [0], ...limits },
    ...(drain !== undefined && { drain }),
  });
  return bot;
}
const restart = async (packages: PluginPackage[], limits: Partial<Limits> = {}) => {
  await stopRuntime(bot);
  return start(packages, limits);
};

const person = (workspaceId = 'home') => bot.scopes.make({ workspaceId, userId: 'yas' });
const memory = () => bot.plugins.use('memory');
const remember = async (text: string, { workspaceId = 'home', sensitive = false } = {}) =>
  (await memory()).save(person(workspaceId), {
    text,
    layer: 'user',
    ownerId: 'yas',
    source: { type: 'chat', id: 'c' },
    sensitive,
  });
const texts = async (workspaceId = 'home') =>
  (await (await memory()).list(person(workspaceId), {})).items.map(({ text }) => text).sort();
const inUse = (type: PluginType) => bot.status().find((status) => status.type === type)?.id;

/** Puts something in each type that holds data. */
const fill: Partial<Record<PluginType, () => Promise<unknown>>> = {
  accounts: async () => undefined, // The example always has its owner.
  memory: () => remember('Likes tea'),
  agents: async () =>
    (await bot.plugins.use('agents')).create(person(), {
      name: 'Helper',
      role: '',
      instructions: '',
      gatewayIds: [],
      skillIds: [],
    }),
  gateways: async () =>
    (await bot.plugins.use('gateways')).save(person(), { name: 'Everyday', tools: [] }),
  safety: async () =>
    (await bot.plugins.use('safety')).saveRule(person(), {
      agentId: 'every',
      action: 'mail.send',
      only: {},
      answer: 'deny',
    }),
  automation: async () =>
    (await bot.plugins.use('automation')).save(person(), {
      name: 'Morning',
      on: { type: 'time', cron: '0 8 * * *', timeZone: 'Australia/Sydney' },
      start: { type: 'agent', agentId: 'a', text: 'Hello' },
      paused: false,
    }),
};

test.each(Object.keys(fill) as PluginType[])(
  'replaces a plugin of type %s and goes back, and loses nothing',
  async (type) => {
    // Where there can be many, one that is there from the start would be on already.
    await start(type === 'automation' ? originals : [...originals, second(type)]);
    // Something in the workspace, even for a type that does not use the store.
    await remember('Here');
    await fill[type]!();
    const all = async () =>
      Array.fromAsync(((await bot.plugins.use(type)) as unknown as Movable<Json>).export(person()));
    const before = await all();
    expect(before.length).toBeGreaterThan(0);
    const held = await bot.plugins.use(type);

    const from = `example-${type}`;
    const plan = await bot.replacer.plan(second(type), from);
    expect(plan).toMatchObject({ from, to: `second-${type}`, left: [] });
    expect(plan.moved).toBeGreaterThan(0);
    expect(inUse(type)).toBe(from);

    await bot.replacer.replace(person(), second(type), plan);
    expect(inUse(type)).toBe(`second-${type}`);
    expect(await all()).toEqual(before);
    // Whoever had the plugin before the change now has the new one.
    expect(await held.health()).toEqual({ ok: true });

    await restart([...originals, second(type)]);
    expect(inUse(type)).toBe(`second-${type}`);
    // The example for accounts forgets everything when it stops.
    if (type !== 'accounts') expect(await all()).toEqual(before);
    const last = await all();

    const slot = bot.plugins.live().find(({ package: { manifest } }) => manifest.type === type)!;
    await bot.replacer.goBack(person(), slot.slot);
    expect(inUse(type)).toBe(from);
    if (type !== 'accounts') expect(await all()).toEqual(last);
  },
  20_000,
);

test('going back brings the data as it was, and going forward the newer data', async () => {
  await start([...originals, second('memory')]);
  await remember('First');
  await remember('Elsewhere', { workspaceId: 'work' });
  await bot.replacer.replace(person(), second('memory'), await bot.replacer.plan(second('memory')));
  expect(await texts('work')).toEqual(['Elsewhere']);
  await remember('Second');
  await bot.replacer.goBack(person(), 'memory');
  expect(await texts()).toEqual(['First']);
  await bot.replacer.goBack(person(), 'memory');
  expect(await texts()).toEqual(['First', 'Second']);

  const [kept] = await bot.replacer.kept('memory');
  expect(kept).toMatchObject({ pluginId: 'example-memory', dataSet: 'example-memory' });
  await bot.replacer.forget(kept!.dataSet);
  await expect(bot.replacer.goBack(person(), 'memory')).rejects.toThrow('no earlier plugin');
  expect(existsSync(join(folder.pluginData, 'example-memory'))).toBe(false);
  expect(await texts()).toEqual(['First', 'Second']);
  expect((await bot.activity.list(person())).items).toMatchObject([
    { action: 'plugin.replace', by: { type: 'user', id: 'yas' }, result: 'done' },
    {},
    { summary: 'Replaced Example memory with Second memory' },
  ]);
  expect(await readdir(folder.backups)).toHaveLength(1);
});

test('lists what cannot move before anything changes, and holds the owner to it', async () => {
  await start([...originals, ...others]);
  await remember('Tea');
  const secret = await remember('Doctor on Monday', { sensitive: true });
  const plan = await bot.replacer.plan(named('leaves-some'));
  expect(plan).toMatchObject({
    moved: 1,
    left: [{ id: secret.id, reason: 'It is sensitive.' }],
  });
  expect(inUse('memory')).toBe('example-memory');
  expect(await readdir(folder.pluginData)).not.toContain('leaves-some~trial');

  // One more since the owner looked, which they have not agreed to leave behind.
  await remember('Another secret', { sensitive: true });
  await expect(bot.replacer.replace(person(), named('leaves-some'), plan)).rejects.toThrow(
    'Something else cannot be moved now: It is sensitive.',
  );
  expect(inUse('memory')).toBe('example-memory');
  expect(await texts()).toHaveLength(3);

  await bot.replacer.replace(
    person(),
    named('leaves-some'),
    await bot.replacer.plan(named('leaves-some')),
  );
  expect(await texts()).toEqual(['Tea']);
});

test.each(['cannot-start', 'loses-some', 'cannot-import'])(
  'one that %s leaves the old plugin working',
  async (id) => {
    await start([...originals, ...others]);
    await remember('Tea');
    await remember('Coffee');
    await expect(bot.replacer.plan(named(id))).rejects.toThrow();
    // Even if it only goes wrong after the owner has agreed.
    const agreed: Plan = {
      slot: 'memory',
      from: 'example-memory',
      to: id,
      moved: 2,
      left: [],
      jobs: [],
    };
    await expect(bot.replacer.replace(person(), named(id), agreed)).rejects.toThrow();
    expect(inUse('memory')).toBe('example-memory');
    await remember('Water');
    expect(await texts()).toEqual(['Coffee', 'Tea', 'Water']);
    expect((await readdir(folder.pluginData)).filter((name) => name.startsWith(id))).toEqual([]);
    expect(await bot.replacer.kept('memory')).toEqual([]);
  },
);

test('waits for work under way, and new work waits for the new plugin', async () => {
  await start([one('memory'), named('slow')]);
  await bot.replacer.replace(person(), named('slow'), await bot.replacer.plan(named('slow')));
  const plan = await bot.replacer.plan(one('memory'));
  const under = remember('Under way');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const change = bot.replacer.replace(person(), one('memory'), plan);
  await expect(bot.replacer.plan(named('slow'))).rejects.toThrow('Another plugin is being changed');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const later = remember('Later');
  await Promise.all([under, change, later]);
  expect(inUse('memory')).toBe('example-memory');
  expect(await texts()).toEqual(['Later', 'Under way']);
});

test('gives up if the work under way takes too long', async () => {
  await start([one('memory'), named('slow')], {}, 100);
  await bot.replacer.replace(person(), named('slow'), await bot.replacer.plan(named('slow')));
  const plan = await bot.replacer.plan(one('memory'));
  const under = remember('Under way');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await expect(bot.replacer.replace(person(), one('memory'), plan)).rejects.toThrow('too long');
  await under;
  expect(inUse('memory')).toBe('slow');
  expect(await texts()).toEqual(['Under way']);
});

test('unfinished jobs are listed, and stopped only if the owner agrees', async () => {
  await start([...originals, second('framework')]);
  const gateway = await (
    await bot.plugins.use('gateways')
  ).save(person(), { name: 'Everyday', tools: [{ pluginId: 'example-tools' }] });
  const agent = await (
    await bot.plugins.use('agents')
  ).create(person(), {
    name: 'Helper',
    role: '',
    instructions: '',
    model: { pluginId: 'example-models', model: 'echo' },
    gatewayIds: [gateway.id],
    skillIds: [],
  });
  const { id: chatId } = await bot.chats.create(person(), { agentId: agent.id, title: '' });
  const text = `use ${gateway.id}.example-tools.echo`;
  const message = await bot.chats.add(person(), { chatId, from: 'user', text }, 'm');
  const scope = bot.scopes.make({ workspaceId: 'home', agentId: agent.id, jobId: 'job-1' });
  const framework = await bot.plugins.use('framework');
  await framework.start(scope, {
    id: 'job-1',
    agentId: agent.id,
    chatId,
    messageId: message.id,
    from: { type: 'person', id: 'yas' },
  });
  // It waits for a person to allow the tool.
  await vi.waitFor(async () => expect(await framework.status(scope, 'job-1')).toBe('waiting'));

  const plan = await bot.replacer.plan(second('framework'));
  expect(plan.jobs.map(({ id }) => id)).toEqual(['job-1']);
  await expect(bot.replacer.replace(person(), second('framework'), plan)).rejects.toThrow(
    '1 job is not finished.',
  );
  expect(inUse('framework')).toBe('example-framework');
  expect(await framework.status(scope, 'job-1')).toBe('waiting');
  await bot.replacer.replace(person(), second('framework'), plan, { stopJobs: true });
  expect(inUse('framework')).toBe('second-framework');
});

test('a broken plugin gives way to the last one that worked', async () => {
  const packages = [one('memory'), named('breaks-later')];
  await start(packages, { crashes: 0 });
  await remember('Before');
  const item = named('breaks-later');
  await bot.replacer.replace(person(), item, await bot.replacer.plan(item));
  await remember('Since');
  await expect((await memory()).recall(person(), 'crash', 1)).rejects.toThrow();
  await vi.waitFor(() => expect(inUse('memory')).toBe('example-memory'), 5000);
  expect(await texts()).toEqual(['Before']);
  expect(await bot.replacer.notes()).toEqual([
    {
      slot: 'memory',
      note: 'Breaks later did not work, so Example memory is in use again.',
    },
  ]);
  // What was saved since is kept, and one click away.
  await bot.replacer.goBack(person(), 'memory');
  expect(await texts()).toEqual(['Before', 'Since']);

  // Its files are gone, as when a disk was not there at the start.
  await restart([one('memory')]);
  expect(inUse('memory')).toBe('example-memory');
});

test('never goes back to earlier rules or passwords by itself', async () => {
  await start([...originals, second('safety'), second('accounts')]);
  for (const type of ['safety', 'accounts'] as const) {
    await bot.replacer.replace(person(), second(type), await bot.replacer.plan(second(type)));
  }
  const broken = (['safety', 'accounts'] as const).map((type) => ({
    ...named('cannot-start'),
    manifest: { ...second(type).manifest },
  }));
  await restart([...originals, ...broken]);
  expect(bot.status().filter(({ state }) => state === 'failed')).toHaveLength(2);
  expect(inUse('safety')).toBe('second-safety');
  // The owner can, even though the present one is broken.
  await bot.replacer.goBack(person(), 'safety');
  expect(bot.status().find(({ type }) => type === 'safety')).toMatchObject({
    id: 'example-safety',
    state: 'active',
  });
});

test('refuses what makes no sense', async () => {
  await start([...originals, second('memory')]);
  const plan = (item: PluginPackage, from?: string) => bot.replacer.plan(item, from);
  await expect(plan(one('memory'))).rejects.toThrow('is in use already');
  await expect(plan(one('tools'))).rejects.toThrow('A tool is not replaced');
  await expect(plan(second('automation'))).rejects.toThrow('nothing for Second automation');
  const needsFramework = second('models');
  needsFramework.manifest.permissions = { use: ['framework'] };
  await expect(plan(needsFramework, 'example-models')).rejects.toThrow('need the other to start');
});
