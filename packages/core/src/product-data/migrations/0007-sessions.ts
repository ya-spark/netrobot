import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('sessions')
    .ifNotExists()
    .addColumn('id', 'text', (column) => column.primaryKey())
    .addColumn('userId', 'text', (column) => column.notNull())
    .addColumn('mustChange', 'integer', (column) => column.notNull())
    .addColumn('expires', 'text', (column) => column.notNull())
    .execute();
}

export async function down() {
  // Only added a table, which stays.
}
