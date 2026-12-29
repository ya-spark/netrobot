import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Kysely } from 'kysely';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { connect, type Database, goBackTo, migrate, openDatabase } from './database.js';
import { contents, fill, shape } from '../testing/tables.js';
import { prepareFolder, productFolder } from './folder.js';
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

const steps = Object.keys(migrations).sort();

test('a new installation makes its folder and database by itself', async () => {
  const folder = productFolder('test', join(root, 'new', 'home'));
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

test.each(steps)('going back from %s, and forward again, loses nothing', async (step) => {
  const db = at('data.db');
  await migrate(db, {}, step);
  await fill(db);
  const before = await contents(db);
  expect(Object.values(before).every(({ length }) => length === 1)).toBe(true);

  const previous = steps[steps.indexOf(step) - 1] ?? null;
  await migrate(db, {}, previous);
  // An older version finds everything as it would have made it.
  const fresh = at('fresh.db');
  await migrate(fresh, {}, previous);
  expect(await shape(db)).toMatchObject(await shape(fresh));

  await migrate(db, {}, step);
  expect(await contents(db)).toEqual(before);
});

test('all the way back and forward loses nothing', async () => {
  const db = at('data.db');
  await migrate(db);
  await fill(db);
  const [before, form] = [await contents(db), await shape(db)];
  await migrate(db, {}, null);
  await migrate(db);
  expect(await contents(db)).toEqual(before);
  expect(await shape(db)).toEqual(form);
});

test('a migration that fails leaves nothing half done', async () => {
  const db = at('data.db');
  await migrate(db);
  const bad = {
    '9999-bad': {
      async up(db: Kysely<never>) {
        await db.schema.createTable('half').addColumn('id', 'text').execute();
        throw new Error('stopped');
      },
    },
  };
  await expect(migrate(db, bad)).rejects.toThrow('stopped');
  expect(await contents(db)).not.toHaveProperty('half');
  await migrate(db);
});

test('data from a newer version is refused, and not touched', async () => {
  const db = at('data.db');
  const newer = { '9999-new': { up: async () => {} } };
  await migrate(db, newer);
  await expect(migrate(db)).rejects.toThrow('a newer version');
  await migrate(db, newer);
});

test('a step can come before one that is already done, and going back undoes it', async () => {
  const db = at('data.db');
  await migrate(db);
  await fill(db);
  const before = await contents(db);
  const added = {
    '0006-between': {
      up: async (db: Kysely<never>) => {
        await db.schema.createTable('between').ifNotExists().addColumn('id', 'text').execute();
      },
      down: async () => {},
    },
  };
  await migrate(db, added);
  expect(await contents(db)).toHaveProperty('between');
  await goBackTo(db, steps, added);
  // The version before does not know the new step, and still opens the data.
  await migrate(db);
  expect(await contents(db)).toMatchObject(before);

  // On a new installation the step was done in the middle.
  const fresh = at('fresh.db');
  await migrate(fresh, added);
  await fill(fresh);
  const made = await contents(fresh);
  await goBackTo(fresh, steps, added);
  await migrate(fresh);
  expect(await contents(fresh)).toEqual(made);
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
