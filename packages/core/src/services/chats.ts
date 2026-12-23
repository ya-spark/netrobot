import { randomUUID } from 'node:crypto';
import {
  type Chat,
  type Chats,
  type Id,
  type Message,
  type Page,
  PluginFailure,
  type Scope,
} from '@netrobot/contracts';
import { sql, type SqlBool } from 'kysely';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { Tables } from '../data/tables.js';
import type { Scopes } from './scopes.js';
import { hasWords } from './words.js';

const pageSize = 100;
const clearing = 'chats.clearAfterDays';

/** The chats, as one plugin or the core itself sees them. */
export class PluginChats implements Chats {
  constructor(
    protected readonly db: Database,
    protected readonly scopes: Scopes,
    /** Goes in front of each message's key, so that two plugins never use the same one. */
    private readonly by: string,
  ) {}

  /** The ones used last come first. */
  async list(scope: Scope, agentId: Id, after?: string): Promise<Page<Chat>> {
    const { workspaceId } = this.scopes.check(scope);
    let query = this.db
      .selectFrom('chats')
      .select(['id', 'agentId', 'title', 'updatedAt'])
      .where((is) => is.and({ workspaceId, agentId }))
      .orderBy('updatedAt', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1);
    if (after !== undefined) {
      const [at, id] = after.split('/');
      query = query.where(sql<SqlBool>`("updatedAt", id) < (${at ?? ''}, ${id ?? ''})`);
    }
    return page(await query.execute(), ({ updatedAt, id }) => `${updatedAt}/${id}`);
  }

  async messages(scope: Scope, chatId: Id, after?: string): Promise<Page<Message>> {
    const { workspaceId } = this.scopes.check(scope);
    const rows = await this.db
      .selectFrom('messages')
      .selectAll()
      .where((is) => is.and({ workspaceId, chatId }))
      .where('seq', '>', Number(after ?? 0))
      .orderBy('seq')
      .limit(pageSize + 1)
      .execute();
    return messagePage(rows);
  }

  async add(scope: Scope, message: Omit<Message, 'id' | 'at'>, key: string): Promise<Message> {
    const { workspaceId } = this.scopes.check(scope);
    const { chatId, from, text, files, jobId } = message;
    const place = { workspaceId, chatId, key: `${this.by}/${key}` };
    const at = new Date().toISOString();
    return this.db.transaction().execute(async (db) => {
      const { numUpdatedRows } = await db
        .updateTable('chats')
        .set({ updatedAt: at })
        .where((is) => is.and({ workspaceId, id: chatId }))
        .executeTakeFirst();
      if (numUpdatedRows === 0n) throw noChat();
      await db
        .insertInto('messages')
        .values({
          ...place,
          id: randomUUID(),
          from,
          text,
          words: text.toLowerCase(),
          files: files ? JSON.stringify(files) : null,
          jobId: jobId ?? null,
          at,
        })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
      return toMessage(
        await db
          .selectFrom('messages')
          .selectAll()
          .where((is) => is.and(place))
          .executeTakeFirstOrThrow(),
      );
    });
  }

  /** Newest first. */
  async search(scope: Scope, text: string, after?: string): Promise<Page<Message>> {
    const { workspaceId } = this.scopes.check(scope);
    let query = this.db
      .selectFrom('messages')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .where(hasWords(text))
      .orderBy('seq', 'desc')
      .limit(pageSize + 1);
    if (after !== undefined) query = query.where('seq', '<', Number(after));
    return messagePage(await query.execute());
  }
}

/** Only the core starts, renames and deletes chats. */
export class CoreChats extends PluginChats {
  constructor(
    db: Database,
    scopes: Scopes,
    /** Deletes what belongs to a chat besides its messages. */
    private readonly forget: (scope: Scope, chatId: Id) => Promise<void> = async () => {},
  ) {
    super(db, scopes, 'core');
  }

  /** Takes back the answers that these jobs gave, because there is a newer one. */
  async dropAnswers(scope: Scope, chatId: Id, jobIds: Id[]): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    if (jobIds.length === 0) return;
    await this.db
      .deleteFrom('messages')
      .where((is) => is.and({ workspaceId, chatId, from: 'agent' }))
      .where('jobId', 'in', jobIds)
      .execute();
  }

  async create(scope: Scope, { agentId, title }: Pick<Chat, 'agentId' | 'title'>): Promise<Chat> {
    const { workspaceId } = this.scopes.check(scope);
    const chat: Chat = { id: randomUUID(), agentId, title, updatedAt: new Date().toISOString() };
    await this.db
      .insertInto('chats')
      .values({ ...chat, workspaceId })
      .execute();
    return chat;
  }

  async rename(scope: Scope, id: Id, title: string): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    const { numUpdatedRows } = await this.db
      .updateTable('chats')
      .set({ title })
      .where((is) => is.and({ workspaceId, id }))
      .executeTakeFirst();
    if (numUpdatedRows === 0n) throw noChat();
  }

  async get(scope: Scope, id: Id): Promise<Chat | undefined> {
    const { workspaceId } = this.scopes.check(scope);
    return this.db
      .selectFrom('chats')
      .select(['id', 'agentId', 'title', 'updatedAt'])
      .where((is) => is.and({ workspaceId, id }))
      .executeTakeFirst();
  }

  /** Days to keep a chat that nobody writes in, or `null` to keep it until it is deleted. */
  /** One message of a chat. */
  async find(scope: Scope, chatId: Id, messageId: Id): Promise<Message | undefined> {
    let after: string | undefined;
    do {
      const page = await this.messages(scope, chatId, after);
      const found = page.items.find(({ id }) => id === messageId);
      if (found) return found;
      after = page.next;
    } while (after !== undefined);
    return undefined;
  }

  async clearAfter(scope: Scope): Promise<number | null> {
    const { workspaceId } = this.scopes.check(scope);
    return (await getOption<number>(this.db, workspaceId, clearing)) ?? null;
  }

  async setClearAfter(scope: Scope, days: number | null): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    if (days !== null && !(Number.isInteger(days) && days >= 1)) {
      throw new PluginFailure('invalid', 'Choose a whole number of days, 1 or more.');
    }
    await setOption(this.db, workspaceId, clearing, days);
  }

  /** Deletes the chats of those who asked for old ones to go. */
  async clearOld(): Promise<void> {
    const rows = await this.db
      .selectFrom('options')
      .select(['workspaceId', 'value'])
      .where('name', '=', clearing)
      .execute();
    for (const { workspaceId, value } of rows) {
      const days = JSON.parse(value) as number | null;
      if (days === null) continue;
      const before = new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
      const old = await this.db
        .selectFrom('chats')
        .select('id')
        .where('workspaceId', '=', workspaceId)
        .where('updatedAt', '<', before)
        .execute();
      const scope = this.scopes.make({ workspaceId });
      for (const { id } of old) await this.delete(scope, id);
    }
  }

  async delete(scope: Scope, chatId: Id): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    await this.forget(scope, chatId);
    await this.db.transaction().execute(async (db) => {
      await db
        .deleteFrom('messages')
        .where((is) => is.and({ workspaceId, chatId }))
        .execute();
      await db
        .deleteFrom('trails')
        .where((is) => is.and({ workspaceId, chatId }))
        .execute();
      await db
        .deleteFrom('chats')
        .where((is) => is.and({ workspaceId, id: chatId }))
        .execute();
    });
  }
}

const noChat = () => new PluginFailure('not_found', 'That chat does not exist.');

type Row = Omit<Tables['messages'], 'seq'> & { seq: number };

const messagePage = (rows: Row[]): Page<Message> => {
  const { items, next } = page(rows, ({ seq }) => String(seq));
  return { items: items.map(toMessage), ...(next !== undefined && { next }) };
};

function page<T>(rows: T[], place: (row: T) => string): Page<T> {
  const items = rows.slice(0, pageSize);
  return { items, ...(rows.length > pageSize && { next: place(items.at(-1)!) }) };
}

function toMessage({ id, chatId, from, text, files, jobId, at }: Row): Message {
  return {
    id,
    chatId,
    from,
    text,
    ...(files !== null && { files: JSON.parse(files) as Id[] }),
    ...(jobId !== null && { jobId }),
    at,
  };
}
