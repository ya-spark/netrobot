import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('schedules')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('ruleId', 'text', (column) => column.notNull())
    .addColumn('spec', 'text', (column) => column.notNull())
    .addColumn('next', 'text')
    .addColumn('chatId', 'text')
    .addPrimaryKeyConstraint('schedules_key', ['workspaceId', 'ruleId'])
    .execute();
  await db.schema
    .createTable('runs')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('id', 'text', (column) => column.primaryKey())
    .addColumn('ruleId', 'text', (column) => column.notNull())
    .addColumn('at', 'text', (column) => column.notNull())
    .addColumn('jobId', 'text')
    .addColumn('state', 'text', (column) => column.notNull())
    .addColumn('attempts', 'integer', (column) => column.notNull())
    .addColumn('nextTry', 'text')
    .addColumn('note', 'text')
    .execute();
}

export async function down() {
  // Only added tables, which stay.
}
