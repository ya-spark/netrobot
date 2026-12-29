import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('happenings')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('ruleId', 'text', (column) => column.notNull())
    .addColumn('key', 'text', (column) => column.notNull())
    .addColumn('at', 'text', (column) => column.notNull())
    .addColumn('content', 'text')
    .addColumn('tries', 'integer', (column) => column.notNull())
    .addPrimaryKeyConstraint('happenings_key', ['workspaceId', 'ruleId', 'key'])
    .execute();
}

export async function down() {
  // Only added a table, which stays.
}
