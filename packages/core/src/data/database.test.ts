import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Kysely, sql } from 'kysely';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { connect, type Database, migrate, openDatabase } from './database.js';
import { prepareFolder } from './folder.js';
import { dataFolder } from '../home.js';
import { migrations } from './migrations/index.js';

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

const steps = Object.keys(migrations);

type Column = { name: string; type: string; notnull: number; pk: number };

/** The tables and indexes, by name. */
async function shape(db: Database) {
  const { rows } = await sql<{ name: string; sql: string }>`
    select name, sql from sqlite_schema where sql is not null and name not like 'migration%'
  `.execute(db);
  return Object.fromEntries(rows.map((row) => [row.name, row.sql]));
}

/** Puts one row in every table, whatever its columns are. */
async function fill(db: Database) {
  for (const { name, isView } of await db.introspection.getTables()) {
    if (isView || name.startsWith('migration')) continue;
    const { rows } = await sql<Column>`select * from pragma_table_info(${name})`.execute(db);
    const row = Object.fromEntries(
      rows.map(({ name, type }) => [
        name,
        /int/i.test(type) ? 7 : /blob/i.test(type) ? Buffer.from([1, 2, 3]) : `"${name} é 你好"`,
      ]),
    );
    await (db as unknown as Kysely<Record<string, object>>).insertInto(name).values(row).execute();
  }
}

async function contents(db: Database) {
  const all: Record<string, unknown[]> = {};
  for (const { name } of await db.introspection.getTables()) {
    if (name.startsWith('migration')) continue;
    all[name] = (await sql`select * from ${sql.table(name)}`.execute(db)).rows;
  }
  return all;
}

test('a new installation makes its folder and database by itself', async () => {
  const folder = dataFolder(join(root, 'new', 'home'));
  await prepareFolder(folder);
  const db = await openDatabase(folder.database);
  open.push(db);
  expect(Object.keys(await contents(db))).toContain('activity');
  if (process.platform !== 'win32') {
    for (const [path, mode] of [
      [folder.root, 0o700],
      [folder.files, 0o700],
      [folder.database, 0o600],
      [`${folder.database}-wal`, 0o600],
    ] as const) {
      expect((await stat(path)).mode & 0o777).toBe(mode);
    }
  }
  // Again, as after a restart.
  await prepareFolder(folder);
});

test("the user's data is not in the program's own folder", () => {
  const program = join(import.meta.dirname, '../../../..');
  expect(dataFolder().root.startsWith(program)).toBe(false);
});

test.each(steps)('going back from %s, and forward again, loses nothing', async (step) => {
  const db = at('data.db');
  await migrate(db, step);
  await fill(db);
  const before = await contents(db);
  expect(Object.values(before).every(({ length }) => length === 1)).toBe(true);

  const previous = steps[steps.indexOf(step) - 1] ?? null;
  await migrate(db, previous);
  // An older version finds everything as it would have made it.
  const fresh = at('fresh.db');
  await migrate(fresh, previous);
  expect(await shape(db)).toMatchObject(await shape(fresh));

  await migrate(db, step);
  expect(await contents(db)).toEqual(before);
});

test('all the way back and forward loses nothing', async () => {
  const db = at('data.db');
  await migrate(db);
  await fill(db);
  const [before, form] = [await contents(db), await shape(db)];
  await migrate(db, null);
  await migrate(db);
  expect(await contents(db)).toEqual(before);
  expect(await shape(db)).toEqual(form);
});

test('a migration that fails leaves nothing half done', async () => {
  const db = at('data.db');
  await migrate(db);
  const bad = {
    ...migrations,
    '9999-bad': {
      async up(db: Kysely<never>) {
        await db.schema.createTable('half').addColumn('id', 'text').execute();
        throw new Error('stopped');
      },
    },
  };
  await expect(migrate(db, '9999-bad', bad)).rejects.toThrow('stopped');
  expect(await contents(db)).not.toHaveProperty('half');
  await migrate(db);
});

test('data from a newer version is refused, and not touched', async () => {
  const db = at('data.db');
  const newer = { ...migrations, '9999-new': { up: async () => {} } };
  await migrate(db, '9999-new', newer);
  await expect(migrate(db)).rejects.toThrow('a newer version');
  await migrate(db, '9999-new', newer);
});

test('work beside a transaction that is undone is kept', async () => {
  const db = at('data.db');
  await migrate(db);
  const option = (name: string) => ({ workspaceId: 'w', name, value: '1' });
  let beside: Promise<unknown> | undefined;
  const undone = db.transaction().execute(async (inside) => {
    await inside.insertInto('options').values(option('inside')).execute();
    beside = db.insertInto('options').values(option('beside')).execute();
    await new Promise((resolve) => setTimeout(resolve, 20));
    throw new Error('undo');
  });
  await expect(undone).rejects.toThrow('undo');
  await beside;
  expect(await db.selectFrom('options').select('name').execute()).toEqual([{ name: 'beside' }]);
});
