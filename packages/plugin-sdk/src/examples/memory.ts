import type { Core, Memory, MemoryItem } from '../index.js';
import { healthy, PluginFailure } from '../index.js';
import { records } from './records.js';

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** Finds memories by the words they share with the question. */
export async function exampleMemory(core: Core): Promise<Memory> {
  const memories = records<MemoryItem>(core.store, 'memories');
  return {
    ...healthy,
    save: (scope, item) => memories.save(scope, { ...item, savedAt: new Date().toISOString() }),
    async recall(scope, about, limit) {
      const all = await memories.all(scope);
      const corrected = new Set(all.map(({ corrects }) => corrects));
      const wanted = words(about);
      return all
        .filter(({ id }) => !corrected.has(id))
        .map((item) => ({ item, score: words(item.text).intersection(wanted).size }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ item }) => item);
    },
    async list(scope, { layer }) {
      const all = await memories.all(scope);
      return { items: all.filter((item) => layer === undefined || item.layer === layer) };
    },
    async update(scope, id, text) {
      const item = await memories.get(scope, id);
      if (!item) throw new PluginFailure('not_found', 'That memory does not exist.');
      return memories.put(scope, { ...item, text });
    },
    delete: memories.delete,
    export: memories.each,
    import: memories.import,
  };
}
