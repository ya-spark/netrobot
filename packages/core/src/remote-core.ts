import {
  type Action,
  calls,
  copyPlain,
  type Core,
  type EventName,
  type Id,
  type Interfaces,
  type Json,
  type PluginType,
  type Scope,
} from '@netrobot/contracts';
import type { Peer } from './peer.js';

const parts = {
  store: { get: 'call', put: 'call', delete: 'call', find: 'call' },
  files: { save: 'call', info: 'call', read: 'stream', delete: 'call' },
  chats: { list: 'call', messages: 'call', add: 'call', search: 'call' },
  manage: { plugins: 'call', activity: 'call', change: 'call', pass: 'call' },
} as const satisfies {
  [P in 'store' | 'files' | 'chats' | 'manage']: Record<keyof Core[P], 'call' | 'stream'>;
};

type AnyCalls = Record<string, (...args: never[]) => unknown>;
type EventHandler = (scope: Scope, data: never) => Promise<void>;

/** What the main process answers when a plugin in its own process uses the core. */
export function coreHandlers(core: Core, plugin: () => Peer): AnyCalls {
  const handlers: AnyCalls = {
    settings: (scope: Scope) => core.settings(scope),
    secret: (scope: Scope, name: string) => core.secret(scope, name),
    profile: (scope: Scope) => core.profile(scope),
    emit: (scope: Scope, name: EventName, data: never) => core.events.emit(scope, name, data),
    on: (name: EventName) =>
      core.events.on(name, async (scope, data) => {
        await plugin().call('event', name, scope, data);
      }),
    act: (scope: Scope, callId: Id, action: Action, run: number) =>
      core.act(scope, callId, action, () => plugin().call('run', run) as Promise<Json>),
    memories: (scope: Scope) => core.memories(scope),
    log: (level: 'info' | 'warn' | 'error', message: string, data?: Json) =>
      core.log(level, message, data),
    findPlugin: async (type: PluginType, pluginId?: string, signInId?: Id) => {
      await core.use(type, pluginId, signInId);
    },
    usePlugin: async (
      type: PluginType,
      pluginId: string | undefined,
      signInId: Id | undefined,
      name: string,
      ...args: never[]
    ) => {
      const used = (await core.use(type, pluginId, signInId)) as unknown as AnyCalls;
      if (!Object.hasOwn(calls[type], name)) throw new Error(`Unknown call ${name}`);
      return used[name]!(...args);
    },
  };
  for (const [part, names] of Object.entries(parts)) {
    for (const name of Object.keys(names)) {
      handlers[`${part}.${name}`] = (...args) =>
        (core[part as keyof typeof parts] as unknown as AnyCalls)[name]!(...args);
    }
  }
  return handlers;
}

/** The core as a plugin sees it from its own process, and what the core may call back. */
export function remoteCore(peer: () => Peer, about: { pluginId: string; folder: string }) {
  const eventHandlers = new Map<EventName, EventHandler[]>();
  const actions = new Map<number, () => Promise<unknown>>();
  let lastAction = 0;

  const forward = (names: Record<string, 'call' | 'stream'>, prefix: string, ...first: unknown[]) =>
    Object.fromEntries(
      Object.entries(names).map(([name, kind]) => [
        name,
        (...args: unknown[]) =>
          first.length > 0
            ? peer()[kind](prefix, ...first, name, ...args)
            : peer()[kind](`${prefix}.${name}`, ...args),
      ]),
    );

  const core = {
    ...about,
    store: forward(parts.store, 'store'),
    files: forward(parts.files, 'files'),
    chats: forward(parts.chats, 'chats'),
    manage: forward(parts.manage, 'manage'),
    settings: (scope: Scope) => peer().call('settings', scope),
    secret: (scope: Scope, name: string) => peer().call('secret', scope, name),
    memories: (scope: Scope) => peer().call('memories', scope),
    profile: (scope: Scope) => peer().call('profile', scope),
    log: (level: string, message: string, data?: Json) =>
      void peer()
        .call('log', level, message, data)
        .catch(() => undefined),
    events: {
      emit: (scope: Scope, name: EventName, data: object) => peer().call('emit', scope, name, data),
      async on(name: EventName, handler: EventHandler) {
        const before = eventHandlers.get(name);
        eventHandlers.set(name, [...(before ?? []), handler]);
        if (!before) await peer().call('on', name);
      },
    },
    async act(scope: Scope, callId: Id, action: Action, run: () => Promise<unknown>) {
      const id = ++lastAction;
      actions.set(id, run);
      try {
        return await peer().call('act', scope, callId, action, id);
      } finally {
        actions.delete(id);
      }
    },
    async use(type: PluginType, pluginId?: string, signInId?: Id) {
      await peer().call('findPlugin', type, pluginId, signInId);
      return forward(
        calls[type],
        'usePlugin',
        type,
        pluginId,
        signInId,
      ) as unknown as Interfaces[typeof type];
    },
  } as unknown as Core;

  const handlers: AnyCalls = {
    event: async (name: EventName, scope: Scope, data: never) => {
      await Promise.all((eventHandlers.get(name) ?? []).map((handler) => handler(scope, data)));
    },
    run: (id: number) => actions.get(id)!(),
  };
  return { core, handlers };
}

/**
 * Copies everything a plugin passes to the core and gets back. A plugin in the main process then
 * cannot rely on anything that would not work from a process of its own.
 */
export function plainCore(core: Core): Core {
  const copied = <P extends 'store' | 'chats' | 'manage'>(part: P): Core[P] =>
    Object.fromEntries(
      Object.keys(parts[part]).map((name) => [
        name,
        async (...args: unknown[]) => {
          const plain = args.map((arg, i) => copyPlain(arg, `${part}.${name} input ${i + 1}`));
          const target = core[part] as unknown as AnyCalls;
          return copyPlain(await target[name]!(...(plain as never[])), `${part}.${name} output`);
        },
      ]),
    ) as unknown as Core[P];
  return {
    ...core,
    store: copied('store'),
    chats: copied('chats'),
    manage: copied('manage'),
  };
}
