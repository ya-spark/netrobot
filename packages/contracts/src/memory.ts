import type { Id, Page, Scope, Time } from './basics.js';
import type { Base, Movable } from './plugin.js';

export interface MemoryItem {
  id: Id;
  text: string;
  /** "user" is the shared memory, "agent" an agent's own, and "named" one the person added. */
  layer: 'user' | 'agent' | 'named' | 'team' | 'project';
  /** Which agent or added memory it is, for those. */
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

/** The memory that every agent is attached to at first. */
export const sharedMemory = 'shared';
/** In `Agent.memoryIds`: the agent's own memory. */
export const ownMemory = 'own';

/** One of the memories that agents are attached to. */
export interface MemoryPlace {
  id: Id;
  name: string;
  kind: 'shared' | 'agent' | 'named';
  /** The agents that use it. */
  agentIds: Id[];
}

/** The id of the memory that an item is in. */
export const memoryOf = ({ layer, ownerId }: Pick<MemoryItem, 'layer' | 'ownerId'>): Id =>
  layer === 'user' ? sharedMemory : ownerId;

/** How an item says that it is in a memory. */
export const placeIn = ({
  id,
  kind,
}: Pick<MemoryPlace, 'id' | 'kind'>): Pick<MemoryItem, 'layer' | 'ownerId'> =>
  kind === 'shared' ? { layer: 'user', ownerId: 'owner' } : { layer: kind, ownerId: id };

/** Where something goes when nobody says which memory. */
export const usualMemory = (places: MemoryPlace[]): MemoryPlace =>
  places.find(({ kind }) => kind === 'shared') ?? places[0]!;

/** Tells a model which memories an agent has, and what goes in each. */
export function placesLine(places: MemoryPlace[], agentId: Id): string {
  const what = ({ id, kind }: MemoryPlace) => {
    if (kind === 'shared') return 'facts about the user, for every agent';
    if (id === agentId) return 'how this one agent should do its work';
    return kind === 'agent'
      ? 'only what another agent of that name works on'
      : 'only what is about it';
  };
  return `The memories, and what goes in each:\n${places
    .map((place) => `- "${place.name}": ${what(place)}`)
    .join('\n')}`;
}

/**
 * The part of the shared memory that says who the person is and what they prefer. Agents that use
 * that memory always know it, not only when it fits the question.
 */
export const aboutYou = 'About you';
/** What a model calls it, as "you" would be the model itself. */
export const aboutTheUser = 'About the user';
const alsoAboutYou = ['about me', 'about user', 'user', 'personal', 'preferences'];

export const isAboutYou = ({ layer, group }: Pick<MemoryItem, 'layer' | 'group'>): boolean =>
  layer === 'user' && group === aboutYou;

/** The groups as a model is told of them. */
export const groupsForModel = (groups: string[]): string =>
  [aboutTheUser, ...groups.filter((group) => group !== aboutYou)].join(', ');

/** The name to keep a group under: one there already, if it differs only in small ways. */
export function groupName(
  given: unknown,
  existing: string[],
  place?: Pick<MemoryItem, 'layer'>,
): string | undefined {
  if (typeof given !== 'string') return undefined;
  const name = given.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (name === '') return undefined;
  const lower = name.toLowerCase();
  if ([aboutYou, aboutTheUser].some((one) => one.toLowerCase() === lower)) return aboutYou;
  if (place?.layer === 'user' && alsoAboutYou.includes(lower)) return aboutYou;
  const same = existing.find((group) => group.toLowerCase() === lower);
  return same ?? name[0]!.toUpperCase() + name.slice(1);
}

export interface Memory extends Base, Movable<MemoryItem> {
  save(scope: Scope, item: Omit<MemoryItem, 'id' | 'savedAt'>): Promise<MemoryItem>;
  /**
   * Best match first. Leaves out memories that a later one corrects. With `from`, only those in
   * these memories, by the ids that `memoryOf` gives.
   */
  recall(scope: Scope, about: string, limit: number, from?: Id[]): Promise<MemoryItem[]>;
  list(
    scope: Scope,
    filter: { layer?: MemoryItem['layer']; after?: string },
  ): Promise<Page<MemoryItem>>;
  /** Without a group, it stays in the one it is in. */
  update(scope: Scope, id: Id, text: string, group?: string): Promise<MemoryItem>;
  /** Also deletes what it corrected, so that nothing old comes back. */
  delete(scope: Scope, id: Id): Promise<void>;
}
