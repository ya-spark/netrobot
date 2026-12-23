import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('trails')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('jobId', 'text', (column) => column.primaryKey())
    .addColumn('chatId', 'text', (column) => column.notNull())
    .addColumn('steps', 'text', (column) => column.notNull())
    .addColumn('ms', 'integer', (column) => column.notNull())
    .execute();
  await db.schema
    .createIndex('trailsByChat')
    .ifNotExists()
    .on('trails')
    .columns(['workspaceId', 'chatId'])
    .execute();
  await db.schema
    .createTable('chatFiles')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('fileId', 'text', (column) => column.primaryKey())
    .addColumn('chatId', 'text', (column) => column.notNull())
    .addColumn('jobId', 'text', (column) => column.notNull())
    .addColumn('callId', 'text', (column) => column.notNull())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('version', 'integer', (column) => column.notNull())
    .execute();
  await db.schema
    .createIndex('chatFilesByChat')
    .ifNotExists()
    .on('chatFiles')
    .columns(['workspaceId', 'chatId'])
    .execute();
}

export async function down() {
  // Only added tables, which stay.
}
