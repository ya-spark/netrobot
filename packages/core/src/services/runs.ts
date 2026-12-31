import { randomUUID } from 'node:crypto';
import type { Id, Page } from '@netro-runtime/contracts';
import type { Run } from '@netrobot/api';
import { sql } from 'kysely';
import type { NetroBotDatabase } from '../product-data/database.js';
import type { NetroBotTables } from '../product-data/tables.js';

export type RunRow = NetroBotTables['runs'];

const pageSize = 50;

/** What is written down about each run of a schedule, and whether the person has looked at it. */
export class Runs {
  constructor(private readonly db: NetroBotDatabase) {}

  /** Newest first. */
  async list(workspaceId: Id, ruleId: Id, after?: string, most = pageSize): Promise<Page<Run>> {
    let query = this.all(workspaceId)
      .where('runs.ruleId', '=', ruleId)
      .orderBy('runs.at', 'desc')
      .orderBy('runs.id', 'desc')
      .limit(most + 1);
    if (after !== undefined) {
      const [at = '', id = ''] = after.split('/');
      query = query.where(sql<boolean>`(runs.at, runs.id) < (${at}, ${id})`);
    }
    const rows = await query.execute();
    const items = rows.slice(0, most).map(toRun);
    const last = items.at(-1);
    return { items, ...(rows.length > most && { next: `${last!.at}/${last!.id}` }) };
  }

  async find(workspaceId: Id, by: { id: Id } | { jobId: Id } | { chatId: Id }) {
    let query = this.all(workspaceId).orderBy('runs.at', 'desc');
    if ('id' in by) query = query.where('runs.id', '=', by.id);
    else if ('jobId' in by) query = query.where('runs.jobId', '=', by.jobId);
    else query = query.where('chats.id', '=', by.chatId);
    const row = await query.limit(1).executeTakeFirst();
    return row && { ...toRun(row), ruleId: row.ruleId };
  }

  /** The run before this moment that gave something, for the one that comes after it. */
  async before(workspaceId: Id, ruleId: Id, agentId: Id, at: string) {
    const row = await this.all(workspaceId)
      .where((is) => is.and({ 'runs.ruleId': ruleId, 'runs.state': 'done' as const }))
      .where('chats.agentId', '=', agentId)
      .where('runs.at', '<', at)
      .orderBy('runs.at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row && { at: row.at, jobId: row.jobId!, chatId: row.chatId! };
  }

  /** The first run in a chat. Older versions kept every run of a schedule in one. */
  firstIn(workspaceId: Id, chatId: Id) {
    return this.all(workspaceId)
      .where('chats.id', '=', chatId)
      .orderBy('runs.at')
      .limit(1)
      .executeTakeFirst();
  }

  async add(run: Pick<RunRow, 'workspaceId' | 'ruleId' | 'at' | 'jobId' | 'state' | 'note'>) {
    const row: RunRow = { ...run, id: randomUUID(), attempts: 0, nextTry: null };
    await this.db.insertInto('runs').values(row).execute();
    return row;
  }

  /** Gives false if the run has moved on since the row was read. */
  async change(row: RunRow, change: Partial<RunRow>): Promise<boolean> {
    const { numUpdatedRows } = await this.db
      .updateTable('runs')
      .set(change)
      .where((is) => is.and({ id: row.id, state: row.state }))
      .executeTakeFirst();
    if (numUpdatedRows === 0n) return false;
    Object.assign(row, change);
    return true;
  }

  /** One that ends again, because the person had it try again, has been seen by them. */
  async end({ workspaceId, id }: RunRow, at: string, seen = false): Promise<void> {
    await this.db
      .insertInto('runEnds')
      .values({ workspaceId, runId: id, at, seen: Number(seen) })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }

  /** How many are not seen yet, by schedule. */
  async unseen(workspaceId: Id): Promise<Map<Id, { runs: number; failed: number }>> {
    const rows = await this.db
      .selectFrom('runEnds')
      .innerJoin('runs', 'runs.id', 'runEnds.runId')
      .select(['runs.ruleId', 'runs.state'])
      .where((is) => is.and({ 'runEnds.workspaceId': workspaceId, 'runEnds.seen': 0 }))
      .execute();
    const found = new Map<Id, { runs: number; failed: number }>();
    for (const { ruleId, state } of rows) {
      const { runs, failed } = found.get(ruleId) ?? { runs: 0, failed: 0 };
      found.set(ruleId, { runs: runs + 1, failed: failed + Number(state !== 'done') });
    }
    return found;
  }

  /** The person has looked at one, at those in a chat, or says so of all. */
  async see(workspaceId: Id, which: { id: Id } | { chatId: Id } | 'all'): Promise<void> {
    let query = this.db
      .updateTable('runEnds')
      .set({ seen: 1 })
      .where((is) => is.and({ workspaceId, seen: 0 }));
    if (which !== 'all' && 'id' in which) query = query.where('runId', '=', which.id);
    else if (which !== 'all') {
      const { chatId } = which;
      query = query.where('runId', 'in', (from) =>
        from
          .selectFrom('runs')
          .innerJoin('jobs', 'jobs.id', 'runs.jobId')
          .select('runs.id')
          .where((is) => is.and({ 'jobs.workspaceId': workspaceId, 'jobs.chatId': chatId })),
      );
    }
    await query.execute();
  }

  async forget(workspaceId: Id, ruleId: Id): Promise<void> {
    await this.db
      .deleteFrom('runEnds')
      .where('workspaceId', '=', workspaceId)
      .where('runId', 'in', (from) =>
        from
          .selectFrom('runs')
          .select('id')
          .where((is) => is.and({ workspaceId, ruleId })),
      )
      .execute();
    await this.db
      .deleteFrom('runs')
      .where((is) => is.and({ workspaceId, ruleId }))
      .execute();
  }

  private all(workspaceId: Id) {
    return this.db
      .selectFrom('runs')
      .leftJoin('runEnds', 'runEnds.runId', 'runs.id')
      .leftJoin('jobs', 'jobs.id', 'runs.jobId')
      .leftJoin('chats', 'chats.id', 'jobs.chatId')
      .leftJoin('workflowRuns', 'workflowRuns.id', 'runs.jobId')
      .selectAll('runs')
      .select([
        'runEnds.at as ended',
        'runEnds.seen',
        'chats.id as chatId',
        'chats.agentId',
        'workflowRuns.id as workflowRunId',
      ])
      .where('runs.workspaceId', '=', workspaceId);
  }
}

type Found = RunRow & {
  ended: string | null;
  seen: number | null;
  chatId: Id | null;
  agentId: Id | null;
  workflowRunId: Id | null;
};

function toRun(row: Found): Run {
  const { id, at, state, note, ended, seen, chatId, agentId, workflowRunId } = row;
  return {
    id,
    at,
    state,
    ...(note && { note }),
    ...(ended && state !== 'missed' && { ms: Date.parse(ended) - Date.parse(at) }),
    ...(seen === 0 && { unseen: true }),
    ...(chatId && agentId && { chat: { agentId, chatId } }),
    ...(workflowRunId && { workflowRunId }),
  };
}
