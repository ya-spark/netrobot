import {
  copyPlain,
  type Id,
  type Json,
  type Page,
  PluginFailure,
  type Query,
  type Scope,
  type Store,
} from '@netrobot/contracts';
import { sql, type SqlBool } from 'kysely';
import type { Database } from '../data/database.js';
import type { Scopes } from './scopes.js';
import { hasWords, wordsIn } from './words.js';

const mostAtOnce = 1000;

/** The place of one item in a sorted list, so that the next page starts after it. */
type Place = [rank: number, value: string | number, id: Id];

/** One plugin's records. The scope decides the workspace, and the core decides the plugin. */
export class PluginStore implements Store {
  constructor(
    private readonly db: Database,
    private readonly scopes: Scopes,
    private readonly plugin: { id: string; dataVersion: number },
  ) {}

  private rows(scope: Scope, collection: string) {
    const { workspaceId } = this.scopes.check(scope);
    return { workspaceId, pluginId: this.plugin.id, collection };
  }

  async get(scope: Scope, collection: string, id: Id): Promise<Json | undefined> {
    const row = await this.db
      .selectFrom('records')
      .select('value')
      .where((is) => is.and({ ...this.rows(scope, collection), id }))
      .executeTakeFirst();
    return row && (JSON.parse(row.value) as Json);
  }

  async put(scope: Scope, collection: string, id: Id, item: Json): Promise<void> {
    const rows = this.rows(scope, collection);
    const plain = copyPlain(item, `${collection}/${id}`);
    if (plain === undefined) throw new PluginFailure('invalid', `${collection}/${id} is empty.`);
    const [value, words] = [JSON.stringify(plain), wordsIn(plain)];
    const { workspaceId, pluginId } = rows;
    await this.db
      .insertInto('dataVersions')
      .values({ workspaceId, pluginId, version: this.plugin.dataVersion })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    await this.db
      .insertInto('records')
      .values({ ...rows, id, value, words })
      .onConflict((conflict) =>
        conflict
          .columns(['workspaceId', 'pluginId', 'collection', 'id'])
          .doUpdateSet({ value, words }),
      )
      .execute();
  }

  async delete(scope: Scope, collection: string, id: Id): Promise<void> {
    await this.db
      .deleteFrom('records')
      .where((is) => is.and({ ...this.rows(scope, collection), id }))
      .execute();
  }

  async find(
    scope: Scope,
    collection: string,
    { where = [], text, sort, limit = 100, after }: Query,
  ): Promise<Page<{ id: Id; value: Json }>> {
    const most = Math.min(Math.max(Math.trunc(limit) || 1, 1), mostAtOnce);
    const [rank, key] = sort ? sortBy(sort.field) : unsorted;
    const order = sort?.descending ? 'desc' : 'asc';
    let query = this.db
      .selectFrom('records')
      .select(['id', 'value', rank.as('rank'), key.as('key')])
      .where((is) => is.and(this.rows(scope, collection)))
      .limit(most + 1);
    if (sort) query = query.orderBy(rank, order).orderBy(key, order);
    query = query.orderBy('id', order);
    for (const condition of where) query = query.where(matches(condition));
    if (text !== undefined) query = query.where(hasWords(text));
    if (after !== undefined) {
      const [r, k, i] = readPlace(after);
      query = query.where(
        sql<SqlBool>`(${rank}, ${key}, id) ${sql.raw(order === 'asc' ? '>' : '<')} (${r}, ${k}, ${i})`,
      );
    }
    const found = await query.execute();
    const items = found.slice(0, most);
    const last = items.at(-1);
    return {
      items: items.map(({ id, value }) => ({ id, value: JSON.parse(value) as Json })),
      ...(found.length > most &&
        last && { next: JSON.stringify([last.rank, last.key, last.id] satisfies Place) }),
    };
  }
}

function path(field: string): string {
  if (field.includes('"')) throw new PluginFailure('invalid', `"${field}" cannot be searched by.`);
  return `$."${field}"`;
}

const unsorted = [sql<number>`0`, sql<string>`''`] as const;

/** Puts missing values first, then true or false, numbers, texts, and anything else. */
function sortBy(field: string) {
  const at = path(field);
  return [
    sql<number>`case json_type(value, ${at})
      when 'true' then 1 when 'false' then 1 when 'integer' then 2 when 'real' then 2
      when 'text' then 3 when 'array' then 4 when 'object' then 4 else 0 end`,
    sql<string | number>`ifnull(value ->> ${at}, '')`,
  ] as const;
}

function matches({ field, is, value }: NonNullable<Query['where']>[number]) {
  const at = path(field);
  // The JSON text, so that 1, "1" and true are three different things. Missing is the same as null.
  const actual = sql<string>`ifnull(value -> ${at}, 'null')`;
  const single = (item: Json) => {
    if (typeof item === 'object' && item !== null) {
      throw new PluginFailure('invalid', `"${field}" can be compared only with a single value.`);
    }
    return JSON.stringify(item);
  };
  if (is === '=') return sql<SqlBool>`${actual} = json(${single(value)})`;
  if (is === 'in') {
    if (!Array.isArray(value)) throw new PluginFailure('invalid', '"in" needs a list.');
    if (value.length === 0) return sql<SqlBool>`false`;
    return sql<SqlBool>`${actual} in (${sql.join(value.map((v) => sql`json(${single(v)})`))})`;
  }
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new PluginFailure('invalid', `"${is}" needs a number or a text.`);
  }
  const types = typeof value === 'number' ? sql`('integer', 'real')` : sql`('text')`;
  return sql<SqlBool>`(json_type(value, ${at}) in ${types}
    and value ->> ${at} ${sql.raw(is === '<' ? '<' : '>')} ${value})`;
}

function readPlace(after: string): Place {
  try {
    const place = JSON.parse(after) as Place;
    if (Array.isArray(place) && place.length === 3) return place;
  } catch {
    // Said below.
  }
  throw new PluginFailure('invalid', 'That is not the start of a next page.');
}
