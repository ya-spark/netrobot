import type { Kysely } from 'kysely';

export async function up(db: Kysely<never>) {
  await db.schema
    .createTable('brands')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('id', 'text', (column) => column.primaryKey())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('at', 'text', (column) => column.notNull())
    .addColumn('look', 'text', (column) => column.notNull())
    .addColumn('usual', 'integer', (column) => column.notNull())
    .addColumn('logoId', 'text')
    .addColumn('logoType', 'text')
    .addColumn('logo', 'blob')
    .execute();
  await db.schema
    .createTable('artefactTemplates')
    .ifNotExists()
    .addColumn('workspaceId', 'text', (column) => column.notNull())
    .addColumn('artefactId', 'text', (column) => column.primaryKey())
    .execute();
}

export async function down() {
  // Only added tables, which stay.
}
