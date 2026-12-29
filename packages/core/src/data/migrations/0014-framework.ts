import { type Kysely, sql } from 'kysely';

/** The plugin type "runtime" is now called "framework". */
export async function up(db: Kysely<never>) {
  await sql`update activations set slot = 'framework' where slot = 'runtime'`.execute(db);
}

export async function down(db: Kysely<never>) {
  await sql`update activations set slot = 'runtime' where slot = 'framework'`.execute(db);
}
