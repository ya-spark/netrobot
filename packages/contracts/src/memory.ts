import type { Id, Page, Scope, Time } from './basics.js';
import type { Base, Movable } from './plugin.js';

export interface MemoryItem {
  id: Id;
  text: string;
  layer: 'user' | 'agent' | 'team' | 'project';
  ownerId: Id;
  /** Where it came from, such as a chat message. */
  source: { type: string; id: Id };
  /** The memory this one corrects. */
  corrects?: Id;
  sensitive: boolean;
  savedAt: Time;
}

/** Something sensitive that waits for a yes before it is saved. */
export type MemorySuggestion = Omit<MemoryItem, 'savedAt'>;

export interface Memory extends Base, Movable<MemoryItem> {
  save(scope: Scope, item: Omit<MemoryItem, 'id' | 'savedAt'>): Promise<MemoryItem>;
  /** Best match first. Leaves out memories that a later one corrects. */
  recall(scope: Scope, about: string, limit: number): Promise<MemoryItem[]>;
  list(
    scope: Scope,
    filter: { layer?: MemoryItem['layer']; after?: string },
  ): Promise<Page<MemoryItem>>;
  update(scope: Scope, id: Id, text: string): Promise<MemoryItem>;
  /** Also deletes what it corrected, so that nothing old comes back. */
  delete(scope: Scope, id: Id): Promise<void>;
}
