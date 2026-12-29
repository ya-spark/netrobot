import { type Kysely, sql } from 'kysely';
import type { Database } from '../data/database.js';

type Column = { name: string; type: string; notnull: number; pk: number };

/** The tables and indexes, by name. */
export async function shape(db: Database) {
  const { rows } = await sql<{ name: string; sql: string }>`
    select name, sql from sqlite_schema where sql is not null and name not like 'migration%'
  `.execute(db);
  return Object.fromEntries(rows.map((row) => [row.name, row.sql]));
}

/** Puts one row in every table, whatever its columns are. */
export async function fill(db: Database) {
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

export async function contents(db: Database) {
  const all: Record<string, unknown[]> = {};
  for (const { name } of await db.introspection.getTables()) {
    if (name.startsWith('migration')) continue;
    all[name] = (await sql`select * from ${sql.table(name)}`.execute(db)).rows;
  }
  return all;
}
