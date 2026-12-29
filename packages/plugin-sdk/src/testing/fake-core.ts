import {
  copyPlain,
  crossing,
  type Chat,
  type Core,
  type EventName,
  type Events,
  type FileInfo,
  type Id,
  type Interfaces,
  type Json,
  type Message,
  PluginFailure,
  type PluginType,
  type Query,
  type Scope,
} from '@netrobot/contracts';

export interface FakeCoreOptions {
  pluginId?: string;
  settings?: Json;
  secrets?: Record<string, string>;
  folder?: string;
  /** What `core.profile` gives back. */
  profile?: string;
  /** What `core.use` gives back. A type that is not here is refused. */
  plugins?: Partial<Interfaces>;
}

export interface FakeCore extends Core {
  /** A scope the core accepts. Any other one is refused, as in the real core. */
  scope(who?: Partial<Omit<Scope, 'token'>>): Scope;
  readonly logs: { level: string; message: string }[];
  readonly emitted: { name: EventName; data: object }[];
}

/**
 * Stands in for the core in tests, and keeps everything in memory. Start a second plugin with
 * the same fake core to test a restart.
 */
export function fakeCore(options: FakeCoreOptions = {}): FakeCore {
  const scopes = new Map<string, string>();
  const records = new Map<string, Map<Id, Json>>();
  const files = new Map<string, { info: FileInfo; content: Uint8Array }>();
  const chats = new Map<string, Chat>();
  const messages: (Message & { workspaceId: Id; key: string })[] = [];
  const handlers = new Map<EventName, ((scope: Scope, data: never) => Promise<void>)[]>();
  const done = new Map<string, Json>();
  let last = 0;
  const nextId = (kind: string) => `${kind}-${++last}`;
  const now = () => new Date().toISOString();

  function check(scope: Scope): Scope {
    const { token, ...who } = scope;
    if (scopes.get(token) !== describeScope(who)) {
      throw new PluginFailure('not_allowed', 'This call did not come from the core.');
    }
    return scope;
  }

  function collection(scope: Scope, name: string) {
    const key = JSON.stringify([check(scope).workspaceId, name]);
    const found = records.get(key) ?? new Map<Id, Json>();
    records.set(key, found);
    return found;
  }

  function messagesIn(scope: Scope) {
    return messages.filter((message) => message.workspaceId === check(scope).workspaceId);
  }

  const publicMessage = ({ workspaceId: _w, key: _k, ...message }: (typeof messages)[number]) =>
    copyPlain(message) as unknown as Message;

  const core: FakeCore = {
    pluginId: options.pluginId ?? 'plugin-under-test',
    folder: options.folder ?? '',
    logs: [],
    emitted: [],

    scope(who = {}) {
      const full = { workspaceId: 'workspace-1', ...who };
      const token = nextId('token');
      scopes.set(token, describeScope(full));
      return Object.freeze({ token, ...full });
    },

    async settings(scope) {
      check(scope);
      return copyPlain(options.settings ?? {}) as Json;
    },
    async secret(scope, name) {
      check(scope);
      const secret = options.secrets?.[name];
      if (secret === undefined) throw new PluginFailure('not_found', `No secret called "${name}".`);
      return secret;
    },

    store: {
      async get(scope, name, id) {
        return copyPlain(collection(scope, name).get(id));
      },
      async put(scope, name, id, value) {
        collection(scope, name).set(id, copyPlain(value, `${name}/${id}`) as Json);
      },
      async delete(scope, name, id) {
        collection(scope, name).delete(id);
      },
      async find(scope, name, query) {
        return page(search(collection(scope, name), query), query.limit ?? 100, query.after);
      },
    },

    files: {
      async save(scope, file, content) {
        const { workspaceId, agentId, userId } = check(scope);
        const parts: Uint8Array[] = [];
        for await (const part of content) parts.push(part);
        const bytes = Buffer.concat(parts);
        const info: FileInfo = {
          ...file,
          id: nextId('file'),
          bytes: bytes.length,
          madeBy: agentId ?? userId ?? workspaceId,
          at: now(),
        };
        files.set(`${workspaceId}/${info.id}`, { info, content: bytes });
        return info;
      },
      async info(scope, id) {
        return files.get(`${check(scope).workspaceId}/${id}`)?.info;
      },
      async *read(scope, id) {
        const file = files.get(`${check(scope).workspaceId}/${id}`);
        if (!file) throw new PluginFailure('not_found', 'That file does not exist.');
        yield file.content;
      },
      async delete(scope, id) {
        files.delete(`${check(scope).workspaceId}/${id}`);
      },
    },

    chats: {
      async list(scope, agentId, after) {
        const { workspaceId } = check(scope);
        const found = [...chats.entries()]
          .filter(([key, chat]) => key.startsWith(`${workspaceId}/`) && chat.agentId === agentId)
          .map(([, chat]) => ({ ...chat }));
        return page(found, 100, after);
      },
      async messages(scope, chatId, after) {
        const found = messagesIn(scope).filter((message) => message.chatId === chatId);
        return page(found.map(publicMessage), 100, after);
      },
      async add(scope, message, key) {
        const { workspaceId, agentId } = check(scope);
        const before = messagesIn(scope).find((item) => item.key === key);
        if (before) return publicMessage(before);
        const at = now();
        const added = { ...message, id: nextId('message'), at, workspaceId, key };
        messages.push(added);
        chats.set(`${workspaceId}/${message.chatId}`, {
          id: message.chatId,
          agentId: agentId ?? '',
          title: message.text.slice(0, 40),
          updatedAt: at,
        });
        return publicMessage(added);
      },
      async search(scope, text, after) {
        const found = messagesIn(scope).filter((message) => includes(message.text, text));
        return page(found.map(publicMessage), 100, after);
      },
    },

    async profile(scope) {
      check(scope);
      return options.profile ?? '';
    },

    async use(type) {
      const plugin = options.plugins?.[type];
      if (!plugin) {
        throw new PluginFailure('not_allowed', `This plugin may not use a plugin of type ${type}.`);
      }
      return crossing(type as PluginType, plugin) as never;
    },

    async memories(scope) {
      const { agentId } = check(scope);
      if (agentId === undefined) return [];
      return [
        { id: agentId, name: 'Own', kind: 'agent', agentIds: [agentId] },
        { id: 'shared', name: 'Shared', kind: 'shared', agentIds: [agentId] },
      ];
    },

    events: {
      async emit(scope, name, data) {
        check(scope);
        core.emitted.push({ name, data });
        for (const handler of handlers.get(name) ?? []) {
          await handler(scope, copyPlain(data) as never).catch(() => undefined);
        }
      },
      async on<K extends EventName>(
        name: K,
        handler: (scope: Scope, data: Events[K]) => Promise<void>,
      ) {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      },
    },

    /** Allows everything, but never does the same call twice. */
    async act(scope, callId, action, run) {
      const key = `${check(scope).workspaceId}/${callId}`;
      if (!done.has(key)) done.set(key, await run(action.details));
      return done.get(key) as never;
    },

    manage: { plugins: notManager, activity: notManager, change: notManager, pass: notManager },
    log(level, message) {
      core.logs.push({ level, message });
    },
  };
  return core;
}

const notManager = () =>
  Promise.reject(new PluginFailure('not_allowed', 'This plugin may not change anything here.'));

function describeScope({ workspaceId, userId, agentId, jobId }: Omit<Scope, 'token'>): string {
  return JSON.stringify([workspaceId, userId ?? null, agentId ?? null, jobId ?? null]);
}

const includes = (text: string, words: string) =>
  words
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.toLowerCase().includes(word));

function search(records: Map<Id, Json>, query: Query): { id: Id; value: Json }[] {
  const field = (value: Json, name: string): Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value[name] ?? null)
      : null;
  const compare = (a: Json, b: Json) =>
    a === b ? 0 : (a as string | number) < (b as string | number) ? -1 : 1;

  const found = [...records.entries()]
    .map(([id, value]) => ({ id, value: copyPlain(value) as Json }))
    .filter(({ value }) => query.text === undefined || includes(JSON.stringify(value), query.text))
    .filter(({ value }) =>
      (query.where ?? []).every(({ field: name, is, value: wanted }) => {
        const actual = field(value, name);
        if (is === 'in') return Array.isArray(wanted) && wanted.includes(actual);
        if (is === '=') return actual === wanted;
        return actual !== null && compare(actual, wanted) === (is === '<' ? -1 : 1);
      }),
    )
    .sort((a, b) => compare(a.id, b.id));
  const { sort } = query;
  if (sort) {
    const direction = sort.descending ? -1 : 1;
    found.sort(
      (a, b) => direction * compare(field(a.value, sort.field), field(b.value, sort.field)),
    );
  }
  return found;
}

function page<T extends { id: Id }>(all: T[], limit: number, after?: string) {
  const start = after === undefined ? 0 : all.findIndex(({ id }) => id === after) + 1;
  const items = all.slice(start, start + limit);
  const more = start + limit < all.length;
  return { items, ...(more && { next: items[items.length - 1]!.id }) };
}
