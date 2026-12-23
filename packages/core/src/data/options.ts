import type { Id, Json } from '@netrobot/contracts';
import type { Database } from './database.js';

/** For choices that are not about one workspace. */
export const everywhere = '';

export async function getOption<T extends Json>(
  db: Database,
  workspaceId: Id,
  name: string,
): Promise<T | undefined> {
  const row = await db
    .selectFrom('options')
    .select('value')
    .where('workspaceId', '=', workspaceId)
    .where('name', '=', name)
    .executeTakeFirst();
  return row && (JSON.parse(row.value) as T);
}

export async function setOption(db: Database, workspaceId: Id, name: string, option: Json) {
  const value = JSON.stringify(option);
  await db
    .insertInto('options')
    .values({ workspaceId, name, value })
    .onConflict((conflict) => conflict.columns(['workspaceId', 'name']).doUpdateSet({ value }))
    .execute();
}
