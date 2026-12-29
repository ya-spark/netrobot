import type { Core, Interfaces, Plugin, PluginType, Framework, Safety } from '@netrobot/contracts';
import { expect, test } from 'vitest';
import { ExampleChatApp, examples } from '../examples/index.js';
import { type Check, fakeCore, pluginChecks } from './index.js';

async function failures(checks: Check[]) {
  const failed: { name: string; message: string }[] = [];
  for (const { name, run } of checks) {
    await run().catch((error: Error) => failed.push({ name, message: error.message }));
  }
  return failed;
}

/** An example plugin with something broken in it. */
function broken<T extends PluginType>(
  make: () => Plugin<T>,
  change: (good: Interfaces[T], core: Core) => Partial<Interfaces[T]>,
): () => Plugin<T> {
  return () => {
    const plugin = make();
    return {
      ...plugin,
      start: async (core) => {
        const good = await plugin.start(core);
        return { ...good, ...change(good, core) };
      },
    };
  };
}

test('a plugin that skips a call fails, and is told which', async () => {
  const plugin = broken(examples.memory, () => ({ recall: undefined }) as never);
  const [first] = await failures(pluginChecks('memory', { plugin }));
  expect(first).toEqual({
    name: 'has every call this type must have',
    message: 'It does not have: recall',
  });
});

test('data that cannot be sent between processes fails, and says where', async () => {
  const plugin = broken(examples.agents, (good) => ({
    list: async (scope) =>
      (await good.list(scope)).map((agent) => ({ ...agent, made: new Date() }) as never),
  }));
  const failed = await failures(pluginChecks('agents', { plugin }));
  expect(failed.map(({ message }) => message)).toContain(
    'agents.list output[0].made is a Date, which cannot be sent between processes.',
  );
});

const slip = async (_: unknown) => undefined;
const mistakes: [string, string, () => Check[]][] = [
  [
    'forgets a restart',
    'saves, recalls, changes and deletes',
    () => pluginChecks('memory', { plugin: broken(examples.memory, forgetful) }),
  ],
  [
    'mixes workspaces',
    'keeps workspaces apart',
    () =>
      pluginChecks('agents', {
        plugin: broken(examples.agents, (good, core) => {
          const own = (core as ReturnType<typeof fakeCore>).scope();
          return { get: (_scope, id) => good.get(own, id), list: () => good.list(own) };
        }),
      }),
  ],
  [
    'loses data in a move',
    'moves all its data to another copy, unchanged',
    () =>
      pluginChecks('gateways', {
        plugin: broken(examples.gateways, (good) => ({
          async *export(scope) {
            for await (const item of good.export(scope)) yield { ...item, tools: [] };
          },
        })),
      }),
  ],
  [
    'gives every agent every tool',
    'gives an agent only the tools behind its own gateways',
    () =>
      pluginChecks('gateways', {
        plugin: broken(examples.gateways, () => ({
          toolsFor: async () => [{ name: 'echo', description: 'Echo', input: {} }],
        })),
      }),
  ],
  [
    'lets a rule allow payments',
    'asks before every payment and permanent deletion, whatever the rules say',
    () => pluginChecks('safety', { plugin: broken(examples.safety, tooTrusting) }),
  ],
  [
    'keeps asking after an answer',
    'lists what is waiting until it is answered',
    () => pluginChecks('safety', { plugin: broken(examples.safety, () => ({ answer: slip })) }),
  ],
  [
    'ignores stop',
    'stops, and does nothing more',
    () => pluginChecks('framework', { plugin: broken(examples.framework, () => ({ stop: slip })) }),
  ],
  [
    'ignores pause',
    'holds a paused job, and finishes it later',
    () =>
      pluginChecks('framework', { plugin: broken(examples.framework, () => ({ pause: slip })) }),
  ],
  [
    'names a tool call differently each time',
    'waits for approval, through a restart',
    () => pluginChecks('framework', { plugin: changingCallIds }),
  ],
  [
    'sends again',
    'sends once for each key',
    () => {
      let app: ExampleChatApp;
      const make = () => examples.channels((app = new ExampleChatApp()));
      return pluginChecks('channels', {
        plugin: broken(make, () => ({
          send: async (_scope, _chat, { text }) => void app.sent.push(text),
        })),
        peer: () => ({ write: (text) => app.write(text), sent: () => app.sent }),
      });
    },
  ],
  [
    'does not say it is finished',
    'answers, and says how many tokens it used',
    () =>
      pluginChecks('models', {
        plugin: broken(examples.models, () => ({
          async *run() {
            yield { type: 'text', text: 'Hello' };
          },
        })),
      }),
  ],
  [
    'lets people guess the password',
    'slows down repeated wrong passwords',
    () =>
      pluginChecks('accounts', {
        plugin: broken(
          () => examples.accounts('yes'),
          (good) => ({
            signIn: async (details) => {
              const result = await good.signIn(details);
              return 'refused' in result ? { refused: result.refused } : result;
            },
          }),
        ),
        signIn: { good: { password: 'yes' }, bad: { password: 'no' } },
      }),
  ],
];

test.each(mistakes)('a plugin that %s fails "%s"', async (_mistake, check, checks) => {
  const failed = await failures(checks());
  expect(failed.map(({ name }) => name)).toContain(check);
});

/** Each copy keeps its data to itself, so a restart loses it. */
function forgetful(): Partial<Interfaces['memory']> {
  const items = new Map<string, never>();
  return {
    save: async (_scope, item) => {
      const saved = { ...item, id: crypto.randomUUID(), savedAt: new Date().toISOString() };
      items.set(saved.id, saved as never);
      return saved;
    },
    recall: async () => [...items.values()],
  };
}

function tooTrusting(good: Safety): Partial<Safety> {
  return {
    async decide(scope, action) {
      const rules = await good.rules(scope);
      return rules.some((rule) => rule.answer === 'allow')
        ? { answer: 'allow' }
        : good.decide(scope, action);
    },
  };
}

/** After a restart, the same tool call gets a new id, so the core cannot recognise it. */
function changingCallIds(): Plugin<'framework'> {
  const plugin = examples.framework();
  const copy = crypto.randomUUID();
  return {
    ...plugin,
    start: (core): Promise<Framework> =>
      plugin.start({
        ...core,
        use: async (type, ...rest) => {
          const used = await core.use(type, ...rest);
          if (type !== 'gateways') return used;
          const gateways = used as Interfaces['gateways'];
          return {
            ...gateways,
            call: (scope, call) => gateways.call(scope, { ...call, id: `${copy}/${call.id}` }),
          } as never;
        },
      }),
  };
}

test('the fake core refuses a scope that a plugin has changed', async () => {
  const core = fakeCore();
  const scope = core.scope();
  await core.store.put(scope, 'things', '1', { a: 1 });
  await expect(
    core.store.get({ ...scope, workspaceId: 'workspace-2' }, 'things', '1'),
  ).rejects.toMatchObject({ code: 'not_allowed' });
});

test('the fake core finds records by field, text, order and page', async () => {
  const core = fakeCore();
  const scope = core.scope();
  for (const [id, size] of [
    ['a', 3],
    ['b', 1],
    ['c', 2],
  ] as const) {
    await core.store.put(scope, 'things', id, { size, name: `Thing ${id}` });
  }
  const ids = async (query: Parameters<Core['store']['find']>[2]) =>
    (await core.store.find(scope, 'things', query)).items.map(({ id }) => id);
  expect(await ids({ where: [{ field: 'size', is: '>', value: 1 }] })).toEqual(['a', 'c']);
  expect(await ids({ where: [{ field: 'size', is: 'in', value: [1, 3] }] })).toEqual(['a', 'b']);
  expect(await ids({ text: 'thing B' })).toEqual(['b']);
  expect(await ids({ sort: { field: 'size', descending: true } })).toEqual(['a', 'c', 'b']);
  const first = await core.store.find(scope, 'things', { limit: 2 });
  expect(first.next).toBe('b');
  expect(await ids({ limit: 2, after: first.next! })).toEqual(['c']);
});
