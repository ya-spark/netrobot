import type { Id, Json, LeftBehind, Scope, Store } from '../index.js';

type Item = { id: Id };

/** One collection of the core's store, holding one kind of item. */
export function records<T extends Item>(store: Store, collection: string) {
  const get = async (scope: Scope, id: Id) =>
    (await store.get(scope, collection, id)) as T | undefined;
  const put = async (scope: Scope, item: T) => {
    await store.put(scope, collection, item.id, item as unknown as Json);
    return item;
  };
  async function* each(scope: Scope): AsyncGenerator<T> {
    let after: string | undefined;
    do {
      const page = await store.find(scope, collection, after === undefined ? {} : { after });
      for (const { value } of page.items) yield value as unknown as T;
      after = page.next;
    } while (after !== undefined);
  }
  return {
    get,
    put,
    each,
    /** Keeps the id it has, or makes a new one. */
    save: (scope: Scope, item: Omit<T, 'id'> & { id?: Id }) =>
      put(scope, { ...item, id: item.id ?? crypto.randomUUID() } as T),
    delete: (scope: Scope, id: Id) => store.delete(scope, collection, id),
    async all(scope: Scope): Promise<T[]> {
      return Array.fromAsync(each(scope));
    },
    async import(scope: Scope, items: AsyncIterable<T>) {
      let moved = 0;
      for await (const item of items) {
        await put(scope, item);
        moved++;
      }
      return { moved, left: [] as LeftBehind[] };
    },
  };
}
