import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('secrets')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('pluginId', 'text', (column) => column.notNull())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('value', 'blob', (column) => column.notNull())
    .addPrimaryKeyConstraint('secretsKey', ['workspaceId', 'pluginId', 'name'])
    .execute();
}

export async function down() {
  // Only added a table, which stays.
}
