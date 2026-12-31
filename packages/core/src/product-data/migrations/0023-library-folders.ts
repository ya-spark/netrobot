import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('libraryAgentFolders')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('libraryId', 'text', (column) => column.notNull())
    .addColumn('agentId', 'text', (column) => column.notNull())
    .addColumn('folder', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('library_agent_folders_key', ['workspaceId', 'libraryId', 'agentId'])
    .execute();
}

export async function down() {
  // Only added a table, which stays.
}
