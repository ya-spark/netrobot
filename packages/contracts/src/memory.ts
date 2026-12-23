import type { Id, Page, Scope, Time } from './basics.js';
import type { Base, Movable } from './plugin.js';

export interface MemoryItem {
  id: Id;
  text: string;
  layer: 'user' | 'agent' | 'team' | 'project';
  ownerId: Id;
  /** What it is about, in a word or two, such as "Work". Without one, it is not sorted yet. */
  group?: string;
  /** Where it came from, such as a chat message. */
  source: { type: string; id: Id };
  /** The memory this one corrects. */
  corrects?: Id;
  sensitive: boolean;
  savedAt: Time;
}

/** Something sensitive that waits for a yes before it is saved. */
export type MemorySuggestion = Omit<MemoryItem, 'savedAt'>;

/** The name to keep a group under: one there already, if it differs only in small ways. */
export function groupName(given: unknown, existing: string[]): string | undefined {
  if (typeof given !== 'string') return undefined;
  const name = given.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (name === '') return undefined;
  const same = existing.find((group) => group.toLowerCase() === name.toLowerCase());
  return same ?? name[0]!.toUpperCase() + name.slice(1);
}

export interface Memory extends Base, Movable<MemoryItem> {
  save(scope: Scope, item: Omit<MemoryItem, 'id' | 'savedAt'>): Promise<MemoryItem>;
  /** Best match first. Leaves out memories that a later one corrects. */
  recall(scope: Scope, about: string, limit: number): Promise<MemoryItem[]>;
  list(
    scope: Scope,
    filter: { layer?: MemoryItem['layer']; after?: string },
  ): Promise<Page<MemoryItem>>;
  /** Without a group, it stays in the one it is in. */
  update(scope: Scope, id: Id, text: string, group?: string): Promise<MemoryItem>;
  /** Also deletes what it corrected, so that nothing old comes back. */
  delete(scope: Scope, id: Id): Promise<void>;
}
