import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Activity } from '@netrobot/contracts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ActivityLog } from './activity.js';
import { type Database, openDatabase } from './database.js';
import { type DataFolder, prepareFolder } from './folder.js';
import { dataFolder } from '../netrobot-data/folder.js';
import { openLog } from './log.js';
import { Secrets } from './secrets.js';

let folder: DataFolder;
let db: Database;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  await prepareFolder(folder);
  db = await openDatabase(folder.database);
});
afterEach(async () => {
  vi.useRealTimers();
  await db.destroy();
  await rm(folder.root, { recursive: true });
});

const home = { workspaceId: 'home' };
const place = { ...home, pluginId: 'gmail', name: 'password' };
const planted = 'p"l&nted/Kéy 12345';

const entry: Omit<Activity, 'id' | 'at'> = {
  by: { type: 'agent', id: 'inbox' },
  pluginId: 'gmail',
  action: 'email.send',
  summary: 'Sent an email to sam@example.com',
  result: 'done',
  decidedBy: { ruleId: 'rule-1', ruleText: 'Inbox may email Sam' },
};

test('keeps secrets through a restart, each in its own place', async () => {
  const secrets = await Secrets.open(db, folder.key);
  await secrets.set(place, 'first');
  await secrets.set(place, planted);
  await secrets.set({ ...place, workspaceId: 'work' }, 'other');

  const again = await Secrets.open(db, folder.key);
  expect(await again.get(place)).toBe(planted);
  expect(await again.names(place)).toEqual(['password']);
  expect(await again.get({ ...place, pluginId: 'other' })).toBeUndefined();
  await again.delete(place);
  expect(await again.get(place)).toBeUndefined();
  expect(await again.get({ ...place, workspaceId: 'work' })).toBe('other');
  if (process.platform !== 'win32') expect((await stat(folder.key)).mode & 0o777).toBe(0o600);
});

test('a secret moved to another plugin, or changed, does not open', async () => {
  const secrets = await Secrets.open(db, folder.key);
  await secrets.set(place, planted);
  await db.updateTable('secrets').set({ pluginId: 'thief' }).execute();
  await expect(secrets.get({ ...place, pluginId: 'thief' })).rejects.toThrow('cannot be opened');
});

test('a missing or wrong main key is an error, and never replaced', async () => {
  const secrets = await Secrets.open(db, folder.key);
  await secrets.set(place, planted);
  await rm(folder.key);
  await expect(Secrets.open(db, folder.key)).rejects.toThrow('The main key is missing');
  await expect(stat(folder.key)).rejects.toThrow();
  await writeFile(folder.key, Buffer.alloc(32, 1).toString('base64'));
  await expect(Secrets.open(db, folder.key)).rejects.toThrow('does not belong to this data');
  await writeFile(folder.key, 'short');
  await expect(Secrets.open(db, folder.key)).rejects.toThrow('is damaged');
});

test('a planted key is nowhere in the logs, the history or the database', async () => {
  await (await Secrets.open(db, folder.key)).set(place, planted);
  // After a restart, it must be hidden before anyone asks for it.
  const { redactor } = await Secrets.open(db, folder.key);
  const clean = (text: string) => redactor.clean(text);
  const forms = [
    planted,
    JSON.stringify(planted),
    encodeURIComponent(planted),
    Buffer.from(planted).toString('base64'),
  ];
  const log = openLog({ folder: folder.logs, name: folder.name, clean });
  const activity = new ActivityLog(db, clean);
  for (const form of forms) {
    log('error', 'gmail', `Could not sign in with ${form}`, { form: [form] });
    await activity.add(home, {
      ...entry,
      summary: `Signed in with ${form}`,
      decidedBy: { ruleId: 'r', ruleText: `May use ${form}` },
    });
  }

  const lines = (await readFile(join(folder.logs, 'netrobot.log'), 'utf8')).trim().split('\n');
  expect(lines.map((line) => JSON.parse(line) as object)).toHaveLength(forms.length);
  const { items } = await activity.list(home);
  expect(items[0]!.summary).toMatch(/^Signed in with \[hidden]=*$/);
  const raw = await Promise.all(
    ['netrobot.db', 'netrobot.db-wal'].map((name) => readFile(join(folder.root, name), 'latin1')),
  );
  const everything = [lines.join(), JSON.stringify(items), ...raw].join();
  for (const form of forms) {
    expect(everything).not.toContain(form);
    expect(everything).not.toContain(Buffer.from(form).toString('latin1'));
  }
});

test('the technical log throws away its oldest entries', async () => {
  const log = openLog({
    folder: folder.logs,
    name: folder.name,
    clean: (text) => text,
    size: 400,
    keep: 2,
  });
  for (let i = 0; i < 40; i++) log('info', 'core', `entry ${i}`);
  expect((await readdir(folder.logs)).sort()).toEqual([
    'netrobot.1.log',
    'netrobot.2.log',
    'netrobot.log',
  ]);
  expect(await readFile(join(folder.logs, 'netrobot.log'), 'utf8')).toContain('entry 39');
});

test('finds entries by who, what, when and result', async () => {
  const activity = new ActivityLog(db, (text) => text);
  const failed = { ...entry, result: 'failed', summary: '100% of it failed' } as const;
  const refused = {
    by: { type: 'plugin', id: 'daily' },
    action: 'file.delete',
    summary: 'Delete notes',
    result: 'refused',
    decidedBy: 'no answer',
  } as const;
  const [first] = [await activity.add(home, entry), await activity.add(home, failed)];
  await activity.add(home, refused);
  await activity.add({ workspaceId: 'work' }, entry);

  const found = async (filter: Parameters<ActivityLog['list']>[1]) =>
    (await activity.list(home, filter)).items.map(({ result }) => result);
  expect((await activity.list(home)).items.at(-1)).toEqual(first);
  expect(await found({})).toEqual(['refused', 'failed', 'done']);
  expect(await found({ agentId: 'inbox' })).toEqual(['failed', 'done']);
  expect(await found({ pluginId: 'daily' })).toEqual(['refused']);
  expect(await found({ result: 'failed' })).toEqual(['failed']);
  expect(await found({ text: '100%' })).toEqual(['failed']);
  expect(await found({ text: 'SAM@' })).toEqual(['done']);
  expect(await found({ since: '2020-01-01T00:00:00+11:00' })).toHaveLength(3);
  expect(await found({ until: '2020-01-01' })).toEqual([]);
  await expect(found({ since: 'yesterday' })).rejects.toThrow('"yesterday" is not a time.');
});

test('gives long histories in pages', async () => {
  const activity = new ActivityLog(db, (text) => text);
  for (let i = 0; i < 120; i++) await activity.add(home, { ...entry, summary: String(i) });
  const seen: string[] = [];
  let after: string | undefined;
  do {
    const page = await activity.list(home, after === undefined ? {} : { after });
    seen.push(...page.items.map(({ summary }) => summary));
    after = page.next;
  } while (after !== undefined);
  expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => String(119 - i)));
});

test('an entry cannot be changed, even by a query', async () => {
  await new ActivityLog(db, (text) => text).add(home, entry);
  await expect(db.updateTable('activity').set({ result: 'failed' }).execute()).rejects.toThrow(
    'The activity history cannot be changed.',
  );
});

test('clears only what is older than the chosen age, and says so', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  const activity = new ActivityLog(db, (text) => text);
  const work = { workspaceId: 'work' };
  await activity.add(home, { ...entry, summary: 'old' });
  await activity.add(work, { ...entry, summary: 'old, elsewhere' });
  vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
  await activity.add(home, { ...entry, summary: 'new' });

  await activity.clearOld();
  expect((await activity.list(home)).items).toHaveLength(2);

  await expect(activity.setClearAfter(home, 0)).rejects.toThrow('1 or more');
  await activity.setClearAfter(home, 30);
  expect(await activity.clearAfter(home)).toBe(30);
  await activity.clearOld();
  await activity.clearOld();
  expect((await activity.list(home)).items.map(({ summary }) => summary)).toEqual([
    'Cleared 1 entry from before 2026-01-02T00:00:00.000Z',
    'new',
  ]);
  expect((await activity.list(work)).items).toHaveLength(1);

  await activity.setClearAfter(home, null);
  vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  await activity.clearOld();
  expect((await activity.list(home)).items).toHaveLength(2);
});
