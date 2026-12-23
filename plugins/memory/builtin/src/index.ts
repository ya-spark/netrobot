import {
  type Core,
  definePlugin,
  healthy,
  type Id,
  type Json,
  type Memory,
  type MemoryItem,
  memoryOf,
  PluginFailure,
  type Scope,
} from '@netrobot/plugin-sdk';

const collection = 'memories';
/** Words that say nothing about what a memory is for. */
const common = new Set(
  'a an and are at be but by do for from have i in is it me my of on or so that the this to was what with you your'.split(
    ' ',
  ),
);

const words = (text: string) =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !common.has(word)));

function memory(core: Core): Memory {
  const get = async (scope: Scope, id: Id) =>
    (await core.store.get(scope, collection, id)) as MemoryItem | undefined;
  const put = async (scope: Scope, item: MemoryItem) => {
    await core.store.put(scope, collection, item.id, item as unknown as Json);
    return item;
  };
  async function* each(scope: Scope): AsyncGenerator<MemoryItem> {
    let after: string | undefined;
    do {
      const page = await core.store.find(scope, collection, after === undefined ? {} : { after });
      for (const { value } of page.items) yield value as unknown as MemoryItem;
      after = page.next;
    } while (after !== undefined);
  }

  return {
    ...healthy,
    save: (scope, item) =>
      put(scope, { ...item, id: crypto.randomUUID(), savedAt: new Date().toISOString() }),
    /**
     * Those that share words with the question come first. While there is room, the others
     * follow, newest first, because "my usual drink" shares no word with "likes green tea".
     */
    async recall(scope, about, limit, from) {
      const all = await Array.fromAsync(each(scope));
      const corrected = new Set(all.map(({ corrects }) => corrects));
      const wanted = words(about);
      return all
        .filter(({ id }) => !corrected.has(id))
        .filter((item) =>
          from
            ? from.includes(memoryOf(item))
            : item.layer !== 'agent' || item.ownerId === (scope.agentId ?? item.ownerId),
        )
        .map((item) => ({ item, score: words(item.text).intersection(wanted).size }))
        .sort((a, b) => b.score - a.score || b.item.savedAt.localeCompare(a.item.savedAt))
        .slice(0, limit)
        .map(({ item }) => item);
    },
    async list(scope, { layer }) {
      const all = await Array.fromAsync(each(scope));
      return { items: all.filter((item) => layer === undefined || item.layer === layer) };
    },
    async update(scope, id, text, group) {
      const item = await get(scope, id);
      if (!item) throw new PluginFailure('not_found', 'That memory does not exist.');
      return put(scope, { ...item, text, ...(group !== undefined && { group }) });
    },
    async delete(scope, id) {
      for (let next: Id | undefined = id; next !== undefined;) {
        const item: MemoryItem | undefined = await get(scope, next);
        await core.store.delete(scope, collection, next);
        next = item?.corrects;
      }
    },
    export: each,
    async import(scope, items) {
      let moved = 0;
      for await (const item of items) {
        await put(scope, item);
        moved++;
      }
      return { moved, left: [] };
    },
  };
}

export default definePlugin('memory', {
  start: async (core) => memory(core),
  async stop() {},
});
