// A small memory plugin to copy and change. It imports only the SDK.
import { definePlugin, healthy, memoryOf, PluginFailure } from '@netrobot/plugin-sdk';

const collection = 'memories';

export default definePlugin('memory', {
  async start({ store }) {
    const all = async (scope) => {
      const items = [];
      let after;
      do {
        const page = await store.find(scope, collection, { after });
        items.push(...page.items.map(({ value }) => value));
        after = page.next;
      } while (after);
      return items;
    };
    const put = async (scope, item) => {
      await store.put(scope, collection, item.id, item);
      return item;
    };

    return {
      ...healthy,
      save: (scope, item) =>
        put(scope, { ...item, id: crypto.randomUUID(), savedAt: new Date().toISOString() }),

      // Change this to find memories in a smarter way. This one counts shared words.
      async recall(scope, about, limit, from = undefined) {
        const items = await all(scope);
        const corrected = new Set(items.map((item) => item.corrects));
        const words = about.toLowerCase().split(/\W+/).filter(Boolean);
        return (
          items
            .filter((item) => !corrected.has(item.id))
            // One agent's own notes are not for another.
            .filter((item) =>
              from
                ? from.includes(memoryOf(item))
                : item.layer !== 'agent' || item.ownerId === (scope.agentId ?? item.ownerId),
            )
            .map((item) => ({
              item,
              score: words.filter((word) => item.text.toLowerCase().includes(word)).length,
            }))
            .filter(({ score }) => score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map(({ item }) => item)
        );
      },

      async list(scope, { layer }) {
        const items = await all(scope);
        return { items: items.filter((item) => !layer || item.layer === layer) };
      },

      async update(scope, id, text, group = undefined) {
        const item = await store.get(scope, collection, id);
        if (!item) throw new PluginFailure('not_found', 'That memory does not exist.');
        return put(scope, { ...item, text, ...(group !== undefined && { group }) });
      },

      // What it corrected goes too, so that nothing old comes back.
      async delete(scope, id) {
        for (let next = id; next;) {
          const item = await store.get(scope, collection, next);
          await store.delete(scope, collection, next);
          next = item?.corrects;
        }
      },

      // These two let the owner move to another memory plugin without losing anything.
      async *export(scope) {
        yield* await all(scope);
      },
      async import(scope, items) {
        let moved = 0;
        for await (const item of items) {
          await put(scope, item);
          moved++;
        }
        return { moved, left: [] };
      },
    };
  },

  async stop() {},
});
