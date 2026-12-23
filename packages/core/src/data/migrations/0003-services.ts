import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('records')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('pluginId', 'text', (column) => column.notNull())
    .addColumn('collection', 'text', (column) => column.notNull())
    .addColumn('id', 'text', (column) => column.notNull())
    .addColumn('value', 'text', (column) => column.notNull())
    .addColumn('words', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('recordsKey', ['workspaceId', 'pluginId', 'collection', 'id'])
    .execute();
  await db.schema
    .createTable('dataVersions')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('pluginId', 'text', (column) => column.notNull())
    .addColumn('version', 'integer', (column) => column.notNull())
    .addPrimaryKeyConstraint('dataVersionsKey', ['workspaceId', 'pluginId'])
    .execute();
  await db.schema
    .createTable('settings')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('pluginId', 'text', (column) => column.notNull())
    .addColumn('value', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('settingsKey', ['workspaceId', 'pluginId'])
    .execute();
  await db.schema
    .createTable('files')
    .ifNotExists()
    .addColumn('id', 'text', (column) => column.primaryKey())
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('type', 'text', (column) => column.notNull())
    .addColumn('bytes', 'integer', (column) => column.notNull())
    .addColumn('madeBy', 'text', (column) => column.notNull())
    .addColumn('at', 'text', (column) => column.notNull())
    .execute();

  await db.schema
    .createTable('chats')
    .ifNotExists()
    .addColumn('id', 'text', (column) => column.primaryKey())
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('agentId', 'text', (column) => column.notNull())
    .addColumn('title', 'text', (column) => column.notNull())
    .addColumn('updatedAt', 'text', (column) => column.notNull())
    .execute();
  await db.schema
    .createIndex('chatsByAgent')
    .ifNotExists()
    .on('chats')
    .columns(['workspaceId', 'agentId', 'updatedAt'])
    .execute();
  await db.schema
    .createTable('messages')
    .ifNotExists()
    .addColumn('seq', 'integer', (column) => column.primaryKey().autoIncrement())
    .addColumn('id', 'text', (column) => column.notNull().unique())
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('chatId', 'text', (column) => column.notNull())
    .addColumn('key', 'text', (column) => column.notNull())
    .addColumn('from', 'text', (column) => column.notNull())
    .addColumn('text', 'text', (column) => column.notNull())
    .addColumn('words', 'text', (column) => column.notNull())
    .addColumn('files', 'text')
    .addColumn('jobId', 'text')
    .addColumn('at', 'text', (column) => column.notNull())
    .addUniqueConstraint('messagesOnce', ['workspaceId', 'chatId', 'key'])
    .execute();

  await db.schema
    .createTable('calls')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('pluginId', 'text', (column) => column.notNull())
    .addColumn('callId', 'text', (column) => column.notNull())
    .addColumn('action', 'text', (column) => column.notNull())
    .addColumn('agentId', 'text')
    .addColumn('jobId', 'text')
    .addColumn('state', 'text', (column) => column.notNull())
    .addColumn('approvalId', 'text')
    .addColumn('answeredBy', 'text')
    .addColumn('result', 'text')
    .addColumn('at', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('callsKey', ['workspaceId', 'pluginId', 'callId'])
    .addUniqueConstraint('callsByApproval', ['workspaceId', 'approvalId'])
    .execute();
}

export async function down() {
  // Only added tables, which stay.
}
