import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('usage')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('agentId', 'text')
    .addColumn('jobId', 'text')
    .addColumn('pluginId', 'text', (column) => column.notNull())
    .addColumn('model', 'text', (column) => column.notNull())
    .addColumn('inputTokens', 'integer', (column) => column.notNull())
    .addColumn('outputTokens', 'integer', (column) => column.notNull())
    .addColumn('cost', 'real')
    .addColumn('at', 'text', (column) => column.notNull())
    .execute();
  await db.schema
    .createIndex('usage_month')
    .ifNotExists()
    .on('usage')
    .columns(['workspaceId', 'at'])
    .execute();
}

export async function down() {
  // Only added a table, which stays.
}
