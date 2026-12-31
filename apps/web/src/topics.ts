/** The parts of a topic, such as "Clients" and "Acme" of "Clients / Acme". The same as in the core. */
export const partsOf = (topic = '') =>
  topic
    .split('/')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean);

export const join = (parts: string[]) => parts.join(' / ');
const key = (parts: string[]) => join(parts).toLowerCase();

/** Whether something in one topic is also in the other, which can be higher up. */
export const isIn = (topic: string | undefined, top: string) => {
  const [parts, first] = [partsOf(topic), partsOf(top)];
  return key(parts.slice(0, first.length)) === key(first);
};

export interface Topic {
  path: string;
  name: string;
  /** How many topics it is inside. */
  depth: number;
  /** How many lines are in it, and in the topics inside it. */
  count: number;
}

/** Every topic, each followed by those inside it. Those that only hold others are there too. */
export function treeOf(topics: string[], items: { group?: string }[]): Topic[] {
  const all = new Map<string, Topic>();
  const add = (topic: string | undefined, count: number) => {
    const parts = partsOf(topic);
    for (let to = 1; to <= parts.length; to++) {
      const path = parts.slice(0, to);
      const known = all.get(key(path));
      if (known) known.count += count;
      else {
        all.set(key(path), { path: join(path), name: path.at(-1)!, depth: to - 1, count });
      }
    }
  };
  for (const topic of topics) add(topic, 0);
  for (const { group } of items) add(group, 1);
  return [...all.values()].sort((a, b) => {
    const [left, right] = [partsOf(a.path), partsOf(b.path)];
    const at = left.findIndex((part, n) => part.toLowerCase() !== right[n]?.toLowerCase());
    return at === -1 ? left.length - right.length : (left[at] ?? '').localeCompare(right[at] ?? '');
  });
}
