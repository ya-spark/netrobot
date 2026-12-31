import { type Chat, type Id, type Page, PluginFailure, type Scope } from '@netro-runtime/contracts';
import type { EventHub, Scopes } from '@netro-runtime/core';
import type { Unseen } from '@netrobot/api';
import { sql } from 'kysely';
import type { NetroBotDatabase } from '../product-data/database.js';

export interface PastChatsOptions {
  db: NetroBotDatabase;
  scopes: Scopes;
  events: EventHub;
}

const pageSize = 100;

/**
 * An agent's past chats, and which of them have an answer that the person has not looked at. The
 * chat of a scheduled run is among them only once the person has carried it on.
 */
export class PastChats {
  constructor(private readonly options: PastChatsOptions) {
    options.events.on('core', 'job.finished', (scope, { jobId, status }) =>
      this.finished(scope, jobId, status),
    );
  }

  /** The ones used last come first. */
  async list(scope: Scope, agentId: Id, after?: string): Promise<Page<Chat>> {
    const { workspaceId } = this.options.scopes.check(scope);
    let query = this.options.db
      .selectFrom('chats')
      .select(['id', 'agentId', 'title', 'updatedAt'])
      .where((is) => is.and({ workspaceId, agentId }))
      .where('id', 'not in', (from) =>
        from.selectFrom('runChats').select('chatId').where('workspaceId', '=', workspaceId),
      )
      .orderBy('updatedAt', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1);
    if (after !== undefined) {
      const [at = '', id = ''] = after.split('/');
      query = query.where(sql<boolean>`("updatedAt", id) < (${at}, ${id})`);
    }
    const rows = await query.execute();
    const items = rows.slice(0, pageSize);
    const last = items.at(-1);
    return { items, ...(rows.length > pageSize && { next: `${last!.updatedAt}/${last!.id}` }) };
  }

  /** The chat belongs to a run of a schedule. */
  async ofRun(scope: Scope, chatId: Id, ruleId: Id): Promise<void> {
    const { workspaceId } = this.options.scopes.check(scope);
    await this.options.db
      .insertInto('runChats')
      .values({ workspaceId, chatId, ruleId })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }

  /** The person writes in it, so from now on it is one of the past chats. */
  async carryOn(scope: Scope, chatId: Id): Promise<void> {
    await this.remove('runChats', this.person(scope), chatId);
  }

  async unseen(scope: Scope): Promise<Unseen['chats']> {
    return this.options.db
      .selectFrom('unseenChats')
      .innerJoin('chats', (join) =>
        join
          .onRef('chats.id', '=', 'unseenChats.chatId')
          .onRef('chats.workspaceId', '=', 'unseenChats.workspaceId'),
      )
      .select(['chats.agentId', 'chats.id as chatId'])
      .where('unseenChats.workspaceId', '=', this.person(scope))
      .execute();
  }

  async see(scope: Scope, chatId: Id): Promise<void> {
    await this.remove('unseenChats', this.person(scope), chatId);
  }

  /** Only what the person asked for here. A schedule marks its run, and a channel has shown it. */
  private async finished(scope: Scope, jobId: Id, status: string): Promise<void> {
    const { workspaceId } = this.options.scopes.check(scope);
    if (status === 'stopped') return;
    const job = await this.options.db
      .selectFrom('jobs')
      .select(['chatId', 'fromType'])
      .where((is) => is.and({ workspaceId, id: jobId }))
      .executeTakeFirst();
    if (job?.fromType !== 'person') return;
    await this.options.db
      .insertInto('unseenChats')
      .values({ workspaceId, chatId: job.chatId })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }

  private async remove(table: 'runChats' | 'unseenChats', workspaceId: Id, chatId: Id) {
    await this.options.db
      .deleteFrom(table)
      .where((is) => is.and({ workspaceId, chatId }))
      .execute();
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) throw new PluginFailure('not_allowed', 'A person must ask for this.');
    return workspaceId;
  }
}
