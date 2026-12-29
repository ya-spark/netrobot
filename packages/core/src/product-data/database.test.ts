import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { connect, type Database, migrate, openDatabase } from '../data/database.js';
import { migrations } from '../data/migrations/index.js';
import { contents, fill, shape } from '../testing/tables.js';
import { withOwnTables } from './database.js';
import { dataFolder } from './folder.js';
import { migrations as own } from './migrations/index.js';

let root: string;
let open: Database[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-'));
});
afterEach(async () => {
  await Promise.all(open.map((db) => db.destroy()));
  open = [];
  await rm(root, { recursive: true });
});

function at(name: string) {
  const db = connect(join(root, name));
  open.push(db);
  return db;
}

const steps = Object.keys({ ...migrations, ...own }).sort();

test("the user's data is not in the program's own folder", () => {
  const program = join(import.meta.dirname, '../../../..');
  expect(dataFolder().root.startsWith(program)).toBe(false);
});

test.each(steps)('going back from %s, and forward again, loses nothing', async (step) => {
  const db = at('data.db');
  await migrate(db, own, step);
  await fill(db);
  const before = await contents(db);
  expect(Object.values(before).every(({ length }) => length === 1)).toBe(true);

  const previous = steps[steps.indexOf(step) - 1] ?? null;
  await migrate(db, own, previous);
  // An older version finds everything as it would have made it.
  const fresh = at('fresh.db');
  await migrate(fresh, own, previous);
  expect(await shape(db)).toMatchObject(await shape(fresh));

  await migrate(db, own, step);
  expect(await contents(db)).toEqual(before);
});

test('all the way back and forward loses nothing', async () => {
  const db = at('data.db');
  await migrate(db, own);
  await fill(db);
  const [before, form] = [await contents(db), await shape(db)];
  await migrate(db, own, null);
  await migrate(db, own);
  expect(await contents(db)).toEqual(before);
  expect(await shape(db)).toEqual(form);
});

test('the runtime alone has none of the tables that only NetroBot uses', async () => {
  const db = await openDatabase(join(root, 'plain.db'));
  open.push(db);
  const tables = Object.keys(await contents(db));
  expect(tables).toContain('jobs');
  for (const name of ['sessions', 'schedules', 'senders', 'changes', 'libraries']) {
    expect(tables).not.toContain(name);
  }
  // A product that is added later finds its place.
  await migrate(db, own);
  await withOwnTables(db).selectFrom('schedules').selectAll().execute();
});
