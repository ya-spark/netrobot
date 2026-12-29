import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json, Manifest, Migration, Query, Scope, Store } from '@netrobot/contracts';
import { fakeCore } from '@netrobot/plugin-sdk/testing';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type Database, openDatabase } from '../data/database.js';
import { type DataFolder, prepareFolder } from '../data/folder.js';
import { dataFolder } from '../netrobot-data/folder.js';
import { Secrets } from '../data/secrets.js';
import { CoreChats, PluginChats } from './chats.js';
import { moveData } from './data-steps.js';
import { EventHub } from './events.js';
import { PluginFiles } from './files.js';
import { Scopes } from './scopes.js';
import { Settings } from './settings.js';
import { PluginStore } from './store.js';

let folder: DataFolder;
let db: Database;
let scopes: Scopes;
let home: Scope;
let work: Scope;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  await prepareFolder(folder);
  db = await openDatabase(folder.database);
  scopes = new Scopes();
  home = scopes.make({ workspaceId: 'home', userId: 'sam' });
  work = scopes.make({ workspaceId: 'work', userId: 'sam' });
});
afterEach(async () => {
  await db.destroy();
  await rm(folder.root, { recursive: true });
});

const store = (id = 'notes', dataVersion = 1) => new PluginStore(db, scopes, { id, dataVersion });
const ids = async (from: Store, scope: Scope, query: Query) =>
  (await from.find(scope, 'things', query)).items.map(({ id }) => id);

test('refuses a scope that was changed, or that it did not make', () => {
  expect(scopes.check(home)).toBe(home);
  const refused = [
    { ...home, workspaceId: 'work' },
    { ...home, agentId: 'inbox' },
    { ...home, token: work.token },
    { workspaceId: 'home', token: '' },
    undefined as unknown as Scope,
    new Scopes().make({ workspaceId: 'home', userId: 'sam' }),
  ];
  for (const scope of refused) {
    expect(() => scopes.check(scope)).toThrow('did not come from the core');
  }
});

test('keeps plugins and workspaces apart', async () => {
  await store().put(home, 'things', 'a', { text: 'secret plan' });
  expect(await store().get(home, 'things', 'a')).toEqual({ text: 'secret plan' });
  for (const [from, scope] of [
    [store('other'), home],
    [store(), work],
  ] as const) {
    expect(await from.get(scope, 'things', 'a')).toBeUndefined();
    expect(await ids(from, scope, { text: 'secret' })).toEqual([]);
    await from.delete(scope, 'things', 'a');
  }
  expect(await store().get(home, 'things', 'a')).toBeDefined();
  const stolen = { ...work, workspaceId: 'home' };
  await expect(store().get(stolen, 'things', 'a')).rejects.toMatchObject({ code: 'not_allowed' });
});

// The fake core that plugin authors test with must answer as the real one does.
describe.each(['the real store', 'the fake one'])('%s', (kind) => {
  let from: Store;
  let scope: Scope;
  beforeEach(async () => {
    const fake = fakeCore();
    [from, scope] = kind === 'the real store' ? [store(), home] : [fake.store, fake.scope()];
    const things: Record<string, Json> = {
      a: { n: 10, name: 'Zoe Émile', done: true, note: '100% "sure"' },
      b: { n: 9, name: 'Adam', done: false },
      c: { n: 9.5, name: 'émile', tags: ['Blue', { deep: '你好世界' }] },
      d: { name: 'No number', n: null },
      e: 'only text',
    };
    for (const [id, value] of Object.entries(things)) await from.put(scope, 'things', id, value);
  });

  test.each<[Query, string[]]>([
    [{}, ['a', 'b', 'c', 'd', 'e']],
    [{ limit: 2 }, ['a', 'b']],
    [{ where: [{ field: 'n', is: '>', value: 9 }] }, ['a', 'c']],
    [{ where: [{ field: 'n', is: '<', value: 9.6 }] }, ['b', 'c']],
    [{ where: [{ field: 'done', is: '=', value: true }] }, ['a']],
    [{ where: [{ field: 'n', is: '=', value: '10' }] }, []],
    [{ where: [{ field: 'n', is: '=', value: null }] }, ['d', 'e']],
    [{ where: [{ field: 'name', is: 'in', value: ['Adam', 'émile'] }] }, ['b', 'c']],
    [{ where: [{ field: 'name', is: 'in', value: [] }] }, []],
    [
      {
        where: [
          { field: 'n', is: '=', value: 9 },
          { field: 'done', is: '=', value: true },
        ],
      },
      [],
    ],
    [{ text: 'ÉMILE' }, ['a', 'c']],
    [{ text: 'zo mile' }, ['a']],
    [{ text: '100%' }, ['a']],
    [{ text: '好世' }, ['c']],
    [{ text: '%' }, ['a']],
    [{ sort: { field: 'n' }, where: [{ field: 'n', is: '>', value: 0 }] }, ['b', 'c', 'a']],
    [
      { sort: { field: 'n', descending: true }, where: [{ field: 'n', is: '>', value: 0 }] },
      ['a', 'c', 'b'],
    ],
  ])('finds %j', async (query, expected) => {
    expect(await ids(from, scope, query)).toEqual(expected);
  });

  test.each<Query>([
    {},
    { sort: { field: 'n' } },
    { sort: { field: 'n', descending: true } },
    { sort: { field: 'name' } },
  ])('gives every item once in pages, for %j', async (query) => {
    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await from.find(scope, 'things', {
        ...query,
        limit: 2,
        ...(after && { after }),
      });
      seen.push(...page.items.map(({ id }) => id));
      after = page.next;
    } while (after !== undefined);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });
});

test('a page goes on in the right place after its last item is deleted', async () => {
  for (const id of ['a', 'b', 'c']) await store().put(home, 'things', id, {});
  const { next } = await store().find(home, 'things', { limit: 2 });
  await store().delete(home, 'things', 'b');
  expect(await ids(store(), home, { after: next! })).toEqual(['c']);
  await expect(store().find(home, 'things', { after: 'x' })).rejects.toThrow('not the start');
  await expect(store().put(home, 'things', 'x', new Date() as never)).rejects.toThrow('a Date');
});

test('keeps files, and gives them only to their own workspace', async () => {
  const files = new PluginFiles(db, scopes, folder.files, 'notes');
  async function* content(fail = false) {
    yield Buffer.from('hello ');
    if (fail) throw new Error('cut off');
    yield Buffer.from('there');
  }
  const info = await files.save(home, { name: '../../evil', type: 'text/plain' }, content());
  expect(info).toMatchObject({ name: '../../evil', bytes: 11, madeBy: 'sam' });
  expect(await files.info(home, info.id)).toEqual(info);
  expect(Buffer.concat(await Array.fromAsync(files.read(home, info.id))).toString()).toBe(
    'hello there',
  );
  await expect(Array.fromAsync(files.read(work, info.id))).rejects.toThrow('does not exist');
  await expect(Array.fromAsync(files.read(home, '../key'))).rejects.toThrow('does not exist');
  await files.delete(work, info.id);
  expect(await readdir(folder.files)).toEqual([info.id]);

  await expect(files.save(home, { name: 'x', type: 'y' }, content(true))).rejects.toThrow();
  expect(await readdir(folder.files)).toEqual([info.id]);
  await files.delete(home, info.id);
  expect(await readdir(folder.files)).toEqual([]);
});

test('keeps chats, and adds each message once', async () => {
  const core = new CoreChats(db, scopes);
  const [one, two] = [new PluginChats(db, scopes, 'one'), new PluginChats(db, scopes, 'two')];
  const { id: chatId } = await core.create(home, { agentId: 'netro', title: 'Trip' });
  const message = { chatId, from: 'agent', text: 'Fly to 東京 on Monday', files: ['f'] } as const;
  const say = (from: PluginChats, text = message.text) =>
    from.add(home, { ...message, files: ['f'], text }, 'key');
  const first = await say(one);
  expect(await say(one, 'Something else')).toEqual(first);
  await say(two, 'Another plugin, with the same key');
  expect((await one.messages(home, chatId)).items).toHaveLength(2);
  expect((await one.search(home, 'monday 東')).items).toEqual([first]);
  expect((await one.search(work, 'monday')).items).toEqual([]);
  expect((await one.messages(work, chatId)).items).toEqual([]);
  await expect(one.add(work, { ...message, files: [] }, 'k')).rejects.toThrow('does not exist');

  for (let i = 0; i < 150; i++) {
    await one.add(home, { chatId, from: 'user', text: String(i) }, `n${i}`);
  }
  const page = await one.messages(home, chatId);
  expect(page.items).toHaveLength(100);
  const rest = await one.messages(home, chatId, page.next);
  expect(rest.items.at(-1)!.text).toBe('149');
  expect(rest.next).toBeUndefined();

  await core.rename(home, chatId, 'Japan');
  expect((await one.list(home, 'netro')).items).toMatchObject([{ id: chatId, title: 'Japan' }]);
  await core.delete(work, chatId);
  expect((await one.list(home, 'netro')).items).toHaveLength(1);
  await core.delete(home, chatId);
  expect((await one.search(home, 'monday')).items).toEqual([]);
});

const manifest = {
  id: 'mail',
  name: 'Mail',
  type: 'channels',
  settings: {
    type: 'object',
    required: ['server', 'password'],
    properties: {
      server: { type: 'string', title: 'Server' },
      port: { type: 'integer', title: 'Port', default: 993 },
      password: { type: 'string', title: 'Password', writeOnly: true },
      token: { type: 'string', writeOnly: true },
    },
  },
} as unknown as Manifest;

test('checks settings, and keeps their secrets apart', async () => {
  const secrets = await Secrets.open(db, folder.key);
  const settings = new Settings(db, scopes, secrets);
  expect(await settings.get(home, manifest)).toEqual({ port: 993 });
  const save = (values: { [name: string]: Json }) => settings.save(home, manifest, values);
  await expect(save({ password: 'hunter2' })).rejects.toThrow('"Server" is needed.');
  await expect(save({ server: 'a' })).rejects.toThrow('"Password" is needed.');
  await expect(save({ server: 'a', password: 'x', port: 'b' })).rejects.toThrow(
    '"Port" must be integer.',
  );

  await save({ server: 'a', password: 'hunter2' });
  expect(await settings.get(home, manifest)).toEqual({ server: 'a', port: 993 });
  expect(await settings.secret(home, manifest, 'password')).toBe('hunter2');
  expect(await settings.form(home, manifest)).toEqual({
    values: { server: 'a', port: 993 },
    secrets: { password: true, token: false },
  });
  // Left out means unchanged.
  await save({ server: 'b', token: 'abcdef' });
  expect(await settings.secret(home, manifest, 'password')).toBe('hunter2');
  await save({ server: 'b', token: '' });
  await expect(settings.secret(home, manifest, 'token')).rejects.toThrow('"token" is not set');
  await expect(settings.secret(work, manifest, 'password')).rejects.toThrow('is not set');
  // A plugin cannot ask for something of its own that it did not describe.
  await secrets.set({ workspaceId: 'home', pluginId: 'mail', name: 'sign-in' }, 'private');
  await expect(settings.secret(home, manifest, 'sign-in')).rejects.toThrow('is not set');
});

test('a listener that fails or hangs reaches nobody else', async () => {
  const logged: string[] = [];
  const hub = new EventHub(scopes, (_level, source) => void logged.push(source), 50);
  const heard = vi.fn(async () => {});
  hub.on('broken', 'memory.saved', () => Promise.reject(new Error('no')));
  hub.on('slow', 'memory.saved', () => new Promise(() => {}));
  hub.on('good', 'memory.saved', heard);
  hub.on('gone', 'memory.saved', heard);
  hub.forget('gone');
  hub.emit(home, 'memory.saved', { memoryId: 'm' });
  await vi.waitFor(() => expect(logged.sort()).toEqual(['broken', 'slow']));
  expect(heard.mock.calls).toEqual([[home, { memoryId: 'm' }]]);

  const pretend = () =>
    hub.emitFrom(manifest, home, 'approval.answered', { approvalId: 'a', answer: 'allow' });
  expect(pretend).toThrow('Mail may not announce "approval.answered".');
});

describe('data steps', () => {
  const steps: Migration[] = [
    {
      to: 2,
      // From one full name to two parts.
      async up(own, scope) {
        for (const { id, value } of (await own.find(scope, 'people', {})).items) {
          const [first, last] = (value as { name: string }).name.split(' ');
          await own.put(scope, 'people', id, { first: first!, last: last! });
        }
      },
      async down(own, scope) {
        for (const { id, value } of (await own.find(scope, 'people', {})).items) {
          const { first, last } = value as { first: string; last: string };
          await own.put(scope, 'people', id, { name: `${first} ${last}` });
        }
      },
    },
    {
      to: 3,
      async up(own, scope) {
        await own.put(scope, 'people', 'new', { first: 'Half', last: 'done' });
        await own.delete(scope, 'people', 'sam');
        throw new Error('broken');
      },
      down: async () => {},
    },
  ];
  const move = (to: number, use = steps) =>
    moveData({ db, scopes }, { id: 'notes', name: 'Notes', steps: use }, store(), to);
  const people = async (scope: Scope) => (await store().find(scope, 'people', {})).items;

  beforeEach(async () => {
    await store().put(home, 'people', 'sam', { name: 'Sam Lee' });
    await store().put(work, 'people', 'ana', { name: 'Ana Diaz' });
  });

  test('go forward and back in every workspace, and lose nothing', async () => {
    await move(2);
    expect(await people(home)).toEqual([{ id: 'sam', value: { first: 'Sam', last: 'Lee' } }]);
    expect(await people(work)).toEqual([{ id: 'ana', value: { first: 'Ana', last: 'Diaz' } }]);
    await move(2);
    await move(1);
    expect(await people(home)).toEqual([{ id: 'sam', value: { name: 'Sam Lee' } }]);
  });

  test('one that fails changes nothing', async () => {
    await expect(move(3)).rejects.toThrow('Notes could not update its data. Nothing was lost.');
    expect(await people(home)).toEqual([{ id: 'sam', value: { first: 'Sam', last: 'Lee' } }]);
    await move(1);
    expect(await people(home)).toEqual([{ id: 'sam', value: { name: 'Sam Lee' } }]);
  });

  test('one that is cut off is put back, and done again', async () => {
    const half: Migration = {
      ...steps[0]!,
      async up(own, scope) {
        await own.put(scope, 'people', 'sam', { first: 'Half' });
        await new Promise(() => {});
      },
    };
    void move(2, [half]);
    await vi.waitFor(async () =>
      expect(await people(home)).toEqual([{ id: 'sam', value: { first: 'Half' } }]),
    );
    await move(2);
    expect(await people(home)).toEqual([{ id: 'sam', value: { first: 'Sam', last: 'Lee' } }]);
  });

  test('a missing step is refused, whichever way', async () => {
    await expect(move(2, [])).rejects.toThrow('does not say how to update its data');
    await move(2);
    await expect(move(1, [])).rejects.toThrow('saved by a newer version of it');
  });
});
