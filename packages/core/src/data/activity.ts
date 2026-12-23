import { randomUUID } from 'node:crypto';
import {
  type Activity,
  type ActivityFilter,
  type Id,
  type Page,
  PluginFailure,
  type Scope,
} from '@netrobot/contracts';
import { sql } from 'kysely';
import type { Database } from './database.js';
import type { Tables } from './tables.js';

const pageSize = 50;
const day = 24 * 60 * 60_000;
const clearing = 'activity.clearAfterDays';

type Workspace = Pick<Scope, 'workspaceId'>;

/** What was done, by whom, and who allowed it. Only the core has this, and plugins can only read. */
export class ActivityLog {
  constructor(
    private readonly db: Database,
    private readonly clean: (text: string) => string,
  ) {}

  async add({ workspaceId }: Workspace, entry: Omit<Activity, 'id' | 'at'>): Promise<Activity> {
    const activity: Activity = {
      ...entry,
      summary: this.clean(entry.summary),
      id: randomUUID(),
      at: new Date().toISOString(),
    };
    const { id, at, by, pluginId, chatId, jobId, action, summary, result, decidedBy } = activity;
    await this.db
      .insertInto('activity')
      .values({
        id,
        workspaceId,
        at,
        byType: by.type,
        byId: by.id,
        pluginId: pluginId ?? null,
        chatId: chatId ?? null,
        jobId: jobId ?? null,
        action,
        summary,
        result,
        decidedBy: this.clean(JSON.stringify(decidedBy)),
      })
      .execute();
    return activity;
  }

  /** Newest first. */
  async list({ workspaceId }: Workspace, filter: ActivityFilter = {}): Promise<Page<Activity>> {
    let query = this.db
      .selectFrom('activity')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .orderBy('seq', 'desc')
      .limit(pageSize + 1);
    const { agentId, pluginId, result, text, since, until, after } = filter;
    if (agentId !== undefined) {
      query = query.where('byType', '=', 'agent').where('byId', '=', agentId);
    }
    if (pluginId !== undefined) {
      query = query.where((is) =>
        is.or([
          is('pluginId', '=', pluginId),
          is.and([is('byType', '=', 'plugin'), is('byId', '=', pluginId)]),
        ]),
      );
    }
    if (result !== undefined) query = query.where('result', '=', result);
    if (since !== undefined) query = query.where('at', '>=', utc(since));
    if (until !== undefined) query = query.where('at', '<', utc(until));
    if (after !== undefined) query = query.where('seq', '<', Number(after));
    if (text !== undefined) {
      const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
      query = query.where(
        sql<boolean>`(summary like ${like} escape '\\' or action like ${like} escape '\\')`,
      );
    }
    const rows = await query.execute();
    const items = rows.slice(0, pageSize);
    return {
      items: items.map(toActivity),
      ...(rows.length > pageSize && { next: String(items.at(-1)!.seq) }),
    };
  }

  /** Days to keep entries for, or `null` to keep them until they are deleted by hand. */
  async clearAfter({ workspaceId }: Workspace): Promise<number | null> {
    const row = await this.db
      .selectFrom('options')
      .select('value')
      .where('workspaceId', '=', workspaceId)
      .where('name', '=', clearing)
      .executeTakeFirst();
    return row ? (JSON.parse(row.value) as number | null) : null;
  }

  async setClearAfter({ workspaceId }: Workspace, days: number | null): Promise<void> {
    if (days !== null && !(Number.isInteger(days) && days >= 1)) {
      throw new PluginFailure('invalid', 'Choose a whole number of days, 1 or more.');
    }
    const value = JSON.stringify(days);
    await this.db
      .insertInto('options')
      .values({ workspaceId, name: clearing, value })
      .onConflict((conflict) => conflict.columns(['workspaceId', 'name']).doUpdateSet({ value }))
      .execute();
  }

  /** Clears old entries in every workspace that asked for it. To be called now and then. */
  async clearOld(now = Date.now()): Promise<void> {
    const chosen = await this.db
      .selectFrom('options')
      .select(['workspaceId', 'value'])
      .where('name', '=', clearing)
      .execute();
    for (const { workspaceId, value } of chosen) {
      const days = JSON.parse(value) as number | null;
      if (days === null) continue;
      const before = new Date(now - days * day).toISOString();
      await this.clear({ workspaceId }, before, { type: 'plugin', id: 'core' }, 'default');
    }
  }

  /** Deletes the entries from before a time. That leaves an entry of its own. */
  async clear(
    { workspaceId }: Workspace,
    before: string,
    by: Activity['by'],
    decidedBy: Activity['decidedBy'],
  ): Promise<number> {
    return this.db.transaction().execute(async (db) => {
      const { numDeletedRows } = await db
        .deleteFrom('activity')
        .where('workspaceId', '=', workspaceId)
        .where('at', '<', utc(before))
        .executeTakeFirst();
      const count = Number(numDeletedRows);
      if (count > 0) {
        await new ActivityLog(db, this.clean).add(
          { workspaceId },
          {
            by,
            action: 'activity.clear',
            summary: `Cleared ${count} ${count === 1 ? 'entry' : 'entries'} from before ${utc(before)}`,
            result: 'done',
            decidedBy,
          },
        );
      }
      return count;
    });
  }
}

/** Times are compared as text, so all of them need the same form. */
function utc(time: string): string {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) throw new PluginFailure('invalid', `"${time}" is not a time.`);
  return date.toISOString();
}

function toActivity(row: Omit<Tables['activity'], 'seq'> & { seq: number }): Activity {
  const { id, at, byType, byId, pluginId, chatId, jobId, action, summary, result } = row;
  return {
    id,
    at,
    by: { type: byType, id: byId as Id },
    ...(pluginId !== null && { pluginId }),
    ...(chatId !== null && { chatId }),
    ...(jobId !== null && { jobId }),
    action,
    summary,
    result,
    decidedBy: JSON.parse(row.decidedBy) as Activity['decidedBy'],
  };
}
