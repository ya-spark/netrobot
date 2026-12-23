import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { PluginFailure } from '@netrobot/contracts';
import { Kysely, sql, SqliteAdapter, SqliteDialect } from 'kysely';
import { type Migration, Migrator, NO_MIGRATIONS } from 'kysely/migration';
import { migrations } from './migrations/index.js';
import type { Tables } from './tables.js';

export type Database = Kysely<Tables>;

/** Kysely expects another SQLite library. Node.js has one built in, with nothing to compile. */
class NodeSqlite extends SqliteDialect {
  constructor(path: string) {
    super({
      database: async () => {
        const db = new DatabaseSync(path, { timeout: 5000 });
        // `full` keeps the last writes through a power cut. That matters for actions already done.
        db.exec('pragma journal_mode = wal; pragma synchronous = full; pragma foreign_keys = on');
        return {
          close: () => db.close(),
          get inTransaction() {
            return db.isTransaction;
          },
          prepare(sql) {
            const statement = db.prepare(sql);
            const values = (list: readonly unknown[]) => list as SQLInputValue[];
            return {
              reader: statement.columns().length > 0,
              all: (list) => statement.all(...values(list)),
              run: (list) => statement.run(...values(list)),
              iterate: (list) => statement.iterate(...values(list)),
            };
          },
        };
      },
    });
  }

  /** SQLite can undo changes to tables, so a migration that fails leaves nothing half done. */
  override createAdapter() {
    return new (class extends SqliteAdapter {
      override get supportsTransactionalDdl() {
        return true;
      }
    })();
  }
}

/** Opens the database without changing its tables. */
export function connect(path: string): Database {
  return new Kysely<Tables>({ dialect: new NodeSqlite(path) });
}

/**
 * Takes the database to one migration, forwards or back. All steps work, or none does.
 * With `null` it goes back to before the first one.
 */
export async function migrate(
  db: Database,
  to: string | null = Object.keys(migrations).at(-1)!,
  known: Record<string, Migration> = migrations,
): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: { getMigrations: async () => known },
    migrationTableName: 'migrations',
    migrationLockTableName: 'migrationLock',
  });
  if ((await applied(db)).some((name) => !Object.hasOwn(known, name))) {
    throw new PluginFailure(
      'unavailable',
      'This data was last used by a newer version of NetroBot. Install that version to open it.',
    );
  }
  const { error } = await migrator.migrateTo(to ?? NO_MIGRATIONS);
  if (error) throw error;
}

/** The migrations this database has had. */
async function applied(db: Database): Promise<string[]> {
  const tables = await db.introspection.getTables();
  if (!tables.some(({ name }) => name === 'migrations')) return [];
  const { rows } = await sql<{ name: string }>`select name from migrations`.execute(db);
  return rows.map(({ name }) => name);
}

/** Opens the database, and brings it up to date. */
export async function openDatabase(path: string): Promise<Database> {
  const db = connect(path);
  try {
    await migrate(db);
    return db;
  } catch (error) {
    await db.destroy();
    throw error;
  }
}
