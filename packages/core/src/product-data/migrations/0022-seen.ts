import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('runEnds')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('runId', 'text', (column) => column.notNull())
    .addColumn('at', 'text', (column) => column.notNull())
    .addColumn('seen', 'integer', (column) => column.notNull())
    .addPrimaryKeyConstraint('run_ends_key', ['workspaceId', 'runId'])
    .execute();
  await db.schema
    .createTable('runChats')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('chatId', 'text', (column) => column.notNull())
    .addColumn('ruleId', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('run_chats_key', ['workspaceId', 'chatId'])
    .execute();
  await db.schema
    .createTable('unseenChats')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('chatId', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('unseen_chats_key', ['workspaceId', 'chatId'])
    .execute();
  await db.schema
    .createTable('scheduleAlerts')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('ruleId', 'text', (column) => column.notNull())
    .addColumn('channelId', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('schedule_alerts_key', ['workspaceId', 'ruleId'])
    .execute();
}

export async function down() {
  // Only added tables, which stay.
}
