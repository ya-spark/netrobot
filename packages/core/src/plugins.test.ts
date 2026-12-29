import { fileURLToPath } from 'node:url';
import {
  type BadPackage,
  type Limits,
  type PluginPackage,
  Plugins,
  type PluginsOptions,
  readPackages,
} from '@netrobot/core';
import { fakeCore } from '@netrobot/plugin-sdk/testing';
import { afterEach, expect, test, vi } from 'vitest';

const version = '0.5.0';
const root = (name: string) => fileURLToPath(new URL(`../test-plugins/${name}/`, import.meta.url));

const isGood = (item: PluginPackage | BadPackage): item is PluginPackage => 'manifest' in item;

async function packages(name: string, bundled = false) {
  const found = await readPackages(root(name), { bundled, version });
  expect(found.filter((item) => !isGood(item))).toEqual([]);
  return found.filter(isGood);
}

const core = fakeCore();
const scope = core.scope();
let running: Plugins | undefined;

function plugins(limits: Partial<Limits> = {}, more: Partial<PluginsOptions> = {}) {
  running = new Plugins({
    services: () => core,
    guard: (_user, _used, calls) => calls,
    limits: { restartDelays: [0], ...limits },
    ...more,
  });
  return running;
}

afterEach(() => running?.stop());

const ask = (model: string) => ({ model, messages: [], tools: [] });

/** Without the ones that never start. */
const troubled = async () =>
  (await packages('trouble')).filter(({ manifest }) => manifest.id === 'troubled');

test.each([true, false])('starts every type, in order (bundled: %s)', async (bundled) => {
  const started: string[] = [];
  const all = plugins(
    {},
    { onState: ({ id }, state) => void (state === 'active' && started.push(id)) },
  );
  const status = await all.start(await packages('good', bundled));
  expect(status.filter(({ state }) => state !== 'active')).toEqual([
    { id: 'example-tools', type: 'tools', state: 'installed' },
  ]);
  const place = (type: string) => started.indexOf(`example-${type}`);
  for (const needed of ['agents', 'models', 'memory', 'gateways']) {
    expect(place(needed)).toBeLessThan(place('framework'));
  }
  expect(place('agents')).toBeLessThan(place('gateways'));
});

test('connects one plugin to another, across processes', async () => {
  const all = plugins();
  await all.start(await packages('good'));
  const agents = await all.use('agents');
  const gateways = await all.use('gateways');
  const { id: gatewayId } = await gateways.save(scope, {
    name: 'Everyday',
    tools: [{ pluginId: 'example-tools' }],
  });
  const agent = await agents.create(scope, {
    name: 'Helper',
    role: '',
    instructions: '',
    gatewayIds: [gatewayId],
    skillIds: [],
  });
  const own = core.scope({ agentId: agent.id, jobId: 'job-1' });
  const tool = (await gateways.toolsFor(own)).find(({ name }) => name.endsWith('.echo'));
  // The server claims this tool only reads. That is not taken as true.
  expect(tool).not.toHaveProperty('effect');
  const call = { id: 'call-1', tool: tool!.name, input: { text: 'hello' } };
  expect(await gateways.call(own, call)).toBe('hello');
});

test('one that fails, hangs or is incomplete does not stop the others', async () => {
  const all = plugins({ start: 1500 });
  const status = await all.start(await packages('trouble'));
  const by = Object.fromEntries(status.map(({ id, ...rest }) => [id, rest]));
  expect(by['fails']).toMatchObject({ state: 'failed', problem: 'This plugin had a problem.' });
  expect(by['hangs-at-start']).toMatchObject({
    state: 'failed',
    problem: 'Starting Hangs at start took too long.',
  });
  expect(by['incomplete']).toMatchObject({ state: 'failed' });
  expect(by['not-a-plugin']).toMatchObject({ state: 'failed' });
  expect(by['troubled']).toMatchObject({ state: 'active' });
});

test('one that hangs at the start holds up only those that need it', async () => {
  const active = new Set<string>();
  const all = plugins(
    { start: 60_000, stop: 1000 },
    { onState: ({ id }, state) => void (state === 'active' && active.add(id)) },
  );
  const start = all.start([...(await packages('trouble')), ...(await packages('good'))]);
  await vi.waitFor(() => {
    expect(active).toContain('example-framework');
    expect(active).toContain('troubled');
  }, 10_000);

  // Stopping NetroBot does not wait for the hung one either.
  await all.stop();
  await start;
  const on = all.status().filter(({ state }) => state === 'active' || state === 'starting');
  expect(on).toEqual([]);
}, 15_000);

test('a crash is a clean error, and the plugin comes back', async () => {
  const all = plugins();
  await all.start(await troubled());
  const models = await all.use('models');
  const [first] = await models.list(core.scope());
  await expect(Array.fromAsync(models.run(scope, ask('crash')))).rejects.toMatchObject({
    code: 'unavailable',
    retry: true,
  });
  await vi.waitFor(
    async () => expect((await models.list(core.scope()))[0]!.id).not.toBe(first!.id),
    5000,
  );
});

test('one that keeps crashing is turned off', async () => {
  const all = plugins({ crashes: 2 });
  await all.start(await troubled());
  const models = await all.use('models');
  for (let i = 0; i < 3; i++) {
    await vi.waitFor(() => models.list(core.scope()), 5000);
    await expect(Array.fromAsync(models.run(scope, ask('crash')))).rejects.toThrow();
  }
  await vi.waitFor(() =>
    expect(all.status()).toEqual([
      {
        id: 'troubled',
        type: 'models',
        state: 'failed',
        problem: 'Troubled was turned off, because it kept crashing.',
      },
    ]),
  );
  await expect(models.list(core.scope())).rejects.toMatchObject({ code: 'unavailable' });
});

test('one that hangs is restarted', async () => {
  const all = plugins({ call: 500, health: 300, stop: 600 });
  await all.start(await troubled());
  const models = await all.use('models');
  const [first] = await models.list(core.scope());
  await expect(models.features()).rejects.toMatchObject({ code: 'timeout' });
  await vi.waitFor(
    async () => expect((await models.list(core.scope()))[0]!.id).not.toBe(first!.id),
    8000,
  );
}, 15_000);

test('a reader that stops early ends an endless stream', async () => {
  const all = plugins();
  await all.start(await troubled());
  const models = await all.use('models');
  let count = 0;
  for await (const _ of models.run(scope, ask('endless'))) if (++count === 100) break;
  expect(await models.list(core.scope())).toHaveLength(1);
});

test('a plugin reaches only what it asked for, and sees no keys', async () => {
  vi.stubEnv('NETROBOT_TEST_SECRET', 'hunter2');
  const all = plugins();
  await all.start([...(await troubled()), ...(await packages('good'))]);
  const models = await all.use('models', 'troubled');
  const reach = Array.fromAsync(models.run(scope, ask('reach')));
  await expect(reach).rejects.toMatchObject({
    code: 'not_allowed',
    message: 'Troubled does not have permission to use a plugin of type "memory".',
  });
  const [seen] = await Array.fromAsync(models.run(scope, ask('secret')));
  expect(seen).toEqual({ type: 'text', text: 'none' });

  const tools = await all.use('tools');
  const names = await tools.call(scope, { id: '1', tool: 'secrets', input: {} });
  expect(names).not.toContain('NETROBOT');
  vi.unstubAllEnvs();
});

test('two sign-ins to one tool never mix', async () => {
  const signIn = async (_pluginId: string, signInId: string) => ({ ACCOUNT: `${signInId}@home` });
  const all = plugins({}, { signIn });
  await all.start(await packages('good'));
  const [work, home] = await Promise.all([
    all.use('tools', 'example-tools', 'work'),
    all.use('tools', 'example-tools', 'home'),
  ]);
  const who = { id: '1', tool: 'account', input: {} };
  expect(await Promise.all([work.call(scope, who), home.call(scope, who)])).toEqual([
    'work@home',
    'home@home',
  ]);
});

test('an MCP server that crashes comes back, and its own errors can be read', async () => {
  const all = plugins();
  await all.start(await packages('good'));
  const tools = await all.use('tools');
  const call = (tool: string, input = {}) => tools.call(scope, { id: '1', tool, input });
  await expect(call('fail')).rejects.toMatchObject({ message: 'The city is not known.' });
  await expect(call('crash')).rejects.toThrow();
  await vi.waitFor(async () => expect(await call('echo', { text: 'back' })).toBe('back'), 5000);
});

test('plugins that need each other first are refused, and say why', async () => {
  const all = plugins();
  const status = await all.start([...(await packages('circle')), ...(await troubled())]);
  const problem = 'Circle agents and Circle memory each need the other to start first.';
  expect(status).toEqual(
    expect.arrayContaining([
      { id: 'circle-agents', type: 'agents', state: 'failed', problem },
      { id: 'circle-memory', type: 'memory', state: 'failed', problem },
      { id: 'troubled', type: 'models', state: 'active' },
    ]),
  );
});

test('only one plugin of a single type can be on', async () => {
  const all = plugins();
  const good = await packages('good');
  const memory = good.find(({ manifest }) => manifest.type === 'memory')!;
  const other = { ...memory, manifest: { ...memory.manifest, id: 'other', name: 'Other memory' } };
  const status = await all.start([memory, memory, other]);
  expect(status.map(({ state, problem }) => [state, problem])).toEqual([
    ['active', undefined],
    ['failed', 'There is already a plugin with the id "example-memory".'],
    ['failed', 'Other memory cannot run beside Example memory. Only one can be on.'],
  ]);
});

test('nothing answers after a stop', async () => {
  const all = plugins();
  await all.start(await packages('good'));
  const memory = await all.use('memory');
  await all.stop();
  await expect(memory.list(scope, {})).rejects.toMatchObject({ message: 'Example memory is off.' });
});
