import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('activity')
    .ifNotExists()
    .addColumn('seq', 'integer', (column) => column.primaryKey().autoIncrement())
    .addColumn('id', 'text', (column) => column.notNull().unique())
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('at', 'text', (column) => column.notNull())
    .addColumn('byType', 'text', (column) => column.notNull())
    .addColumn('byId', 'text', (column) => column.notNull())
    .addColumn('pluginId', 'text')
    .addColumn('chatId', 'text')
    .addColumn('jobId', 'text')
    .addColumn('action', 'text', (column) => column.notNull())
    .addColumn('summary', 'text', (column) => column.notNull())
    .addColumn('result', 'text', (column) => column.notNull())
    .addColumn('decidedBy', 'text', (column) => column.notNull())
    .execute();
  await db.schema
    .createIndex('activityByTime')
    .ifNotExists()
    .on('activity')
    .columns(['workspaceId', 'at'])
    .execute();
  // History can be cleared, but never rewritten.
  await sql`
    create trigger if not exists activity_is_final before update on activity
    begin select raise(abort, 'The activity history cannot be changed.'); end
  `.execute(db);

  await db.schema
    .createTable('options')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('value', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('optionsKey', ['workspaceId', 'name'])
    .execute();
}

export async function down() {
  // Only added tables, which stay.
}
