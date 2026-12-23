import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('senders')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('channelId', 'text', (column) => column.notNull())
    .addColumn('senderId', 'text', (column) => column.notNull())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('state', 'text', (column) => column.notNull())
    .addColumn('externalId', 'text', (column) => column.notNull())
    .addColumn('agentId', 'text')
    .addColumn('chatId', 'text')
    .addPrimaryKeyConstraint('senders_key', ['workspaceId', 'channelId', 'senderId'])
    .execute();
}

export async function down() {
  // Only an added table, which stays.
}
