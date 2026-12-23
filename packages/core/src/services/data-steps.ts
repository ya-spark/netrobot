import { type Core, type Id, type Migration, PluginFailure } from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import type { Scopes } from './scopes.js';

/** A copy of the records from before a step is kept under this name, until the step is done. */
const copyOf = (pluginId: string) => `${pluginId}/before`;

/**
 * Takes a plugin's records in every workspace to one version, a step at a time. If a step fails
 * or is cut off, the records are put back as they were before it.
 */
export async function moveData(
  { db, scopes }: { db: Database; scopes: Scopes },
  /** Here the id is the one of its data set. */
  plugin: { id: string; name: string; steps: readonly Migration[] },
  store: Core['store'],
  target: number,
): Promise<void> {
  const { id: pluginId, name, steps } = plugin;
  const found = await db
    .selectFrom('dataVersions')
    .select(['workspaceId', 'version'])
    .where('pluginId', '=', pluginId)
    .execute();
  for (const { workspaceId, version } of found) {
    await putBack(db, workspaceId, pluginId);
    const scope = scopes.make({ workspaceId });
    for (let at = version; at !== target;) {
      const up = target > at;
      const step = steps.find(({ to }) => to === (up ? at + 1 : at));
      if (!step) {
        throw new PluginFailure(
          'failed',
          up
            ? `${name} does not say how to update its data from version ${at}.`
            : `The data of ${name} was saved by a newer version of it. Install that version again.`,
        );
      }
      await keepCopy(db, workspaceId, pluginId);
      try {
        await (up ? step.up(store, scope) : step.down(store, scope));
      } catch (cause) {
        await putBack(db, workspaceId, pluginId);
        throw new PluginFailure('failed', `${name} could not update its data. Nothing was lost.`, {
          cause,
        });
      }
      at += up ? 1 : -1;
      await finish(db, workspaceId, pluginId, at);
    }
  }
}

async function keepCopy(db: Database, workspaceId: Id, pluginId: string) {
  await db
    .insertInto('records')
    .columns(['workspaceId', 'pluginId', 'collection', 'id', 'value', 'words'])
    .expression((from) =>
      from
        .selectFrom('records')
        .select((is) => [
          'workspaceId',
          is.val(copyOf(pluginId)).as('pluginId'),
          'collection',
          'id',
          'value',
          'words',
        ])
        .where((is) => is.and({ workspaceId, pluginId })),
    )
    .execute();
  await db
    .insertInto('dataVersions')
    .values({ workspaceId, pluginId: copyOf(pluginId), version: 0 })
    .execute();
}

/** Does nothing if the last step was finished. */
async function putBack(db: Database, workspaceId: Id, pluginId: string) {
  await db.transaction().execute(async (inside) => {
    const copy = { workspaceId, pluginId: copyOf(pluginId) };
    const { numDeletedRows } = await inside
      .deleteFrom('dataVersions')
      .where((is) => is.and(copy))
      .executeTakeFirst();
    if (numDeletedRows > 0n) {
      await inside
        .deleteFrom('records')
        .where((is) => is.and({ workspaceId, pluginId }))
        .execute();
      await inside
        .updateTable('records')
        .set({ pluginId })
        .where((is) => is.and(copy))
        .execute();
    } else {
      // Cut off while the copy was being made, before the step began.
      await inside
        .deleteFrom('records')
        .where((is) => is.and(copy))
        .execute();
    }
  });
}

async function finish(db: Database, workspaceId: Id, pluginId: string, version: number) {
  await db.transaction().execute(async (inside) => {
    const copy = { workspaceId, pluginId: copyOf(pluginId) };
    for (const table of ['records', 'dataVersions'] as const) {
      await inside
        .deleteFrom(table)
        .where((is) => is.and(copy))
        .execute();
    }
    await inside
      .updateTable('dataVersions')
      .set({ version })
      .where((is) => is.and({ workspaceId, pluginId }))
      .execute();
  });
}
