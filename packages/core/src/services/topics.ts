import {
  type Id,
  longestGroup,
  type MemoryPlace,
  memoryOf,
  PluginFailure,
  type Scope,
  sharedMemory,
} from '@netro-runtime/contracts';
import {
  type Database,
  getOption,
  type Memories,
  type Plugins,
  type Scopes,
  setOption,
} from '@netro-runtime/core';
import type { MainAgent } from './main-agent.js';
import { everything } from './remembered.js';

/** The memories that are sorted in topics, each with the topics the person made. */
const option = 'memory.topics';
type Kept = { [memoryId: Id]: string[] };

const mostTopics = 300;
/** What every job is told of them must stay short. */
const mostTold = 40;
const between = ' / ';

const invalid = (message: string) => new PluginFailure('invalid', message);

/** The parts of a topic, such as "Clients" and "Acme". */
export const partsOf = (topic: string) =>
  topic
    .split('/')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Whether a topic is this one, or anywhere below it. */
const isIn = (parts: string[], top: string[]) =>
  top.length <= parts.length && top.every((part, at) => same(part, parts[at]!));

export interface TopicsOptions {
  db: Database;
  scopes: Scopes;
  plugins: () => Plugins;
  memories: Memories;
  main: MainAgent;
}

/**
 * Some memories are a list of lines, as they all were at first. Others are sorted in topics, with
 * topics inside them. There the group of a line is the whole way to its topic, such as
 * "Clients / Acme", so a memory can become the other kind without losing anything.
 */
export class Topics {
  constructor(private readonly options: TopicsOptions) {}

  /** The topics the person made, for each memory that is sorted in them. */
  async all(workspaceId: Id): Promise<Kept> {
    return (await getOption<Kept>(this.options.db, workspaceId, option)) ?? {};
  }

  /** Makes a memory one that is sorted in topics, or a list again. */
  async sort(scope: Scope, memoryId: Id, inTopics: boolean): Promise<void> {
    const kept = await this.kept(scope, memoryId);
    if (!inTopics) delete kept[memoryId];
    else kept[memoryId] ??= [];
    await this.keep(scope, kept);
  }

  /** For a memory that is gone. */
  async forget(scope: Scope, memoryId: Id): Promise<void> {
    const kept = await this.all(this.person(scope));
    if (!(memoryId in kept)) return;
    delete kept[memoryId];
    await this.keep(scope, kept);
  }

  async add(scope: Scope, memoryId: Id, topic: string): Promise<string> {
    const kept = await this.kept(scope, memoryId);
    const topics = (kept[memoryId] ??= []);
    const parts = fit(topic);
    if (!topics.some((one) => same(one, parts.join(between)))) {
      if (topics.length >= mostTopics) throw invalid('There are too many topics.');
      topics.push(parts.join(between));
      await this.keep(scope, kept);
    }
    return parts.join(between);
  }

  /** Gives a topic another name or another place. What is in it goes along. */
  async rename(scope: Scope, memoryId: Id, from: string, to: string): Promise<string> {
    const kept = await this.kept(scope, memoryId);
    const [before, after] = [partsOf(from), fit(to)];
    if (before.length === 0) throw invalid('Choose a topic.');
    const moved = isIn(after, before) && after.length > before.length;
    if (moved) throw invalid('A topic cannot go inside itself.');
    const renamed = (topic: string) => {
      const parts = partsOf(topic);
      return isIn(parts, before) ? fit([...after, ...parts.slice(before.length)].join('/')) : parts;
    };
    // All of them first, so that one that gets too long changes nothing.
    const items = (await this.items(scope, memoryId))
      .filter(({ group }) => isIn(partsOf(group ?? ''), before))
      .map((item) => ({ ...item, group: renamed(item.group!).join(between) }));
    const topics = (kept[memoryId] ?? []).map((topic) => renamed(topic).join(between));
    const memory = await this.options.plugins().use('memory');
    for (const { id, text, group } of items) await memory.update(scope, id, text, group);
    kept[memoryId] = [...new Set([...topics, after.join(between)])];
    await this.keep(scope, kept);
    return after.join(between);
  }

  /** With the topics and the lines in it. */
  async delete(scope: Scope, memoryId: Id, topic: string): Promise<void> {
    const kept = await this.kept(scope, memoryId);
    const gone = partsOf(topic);
    if (gone.length === 0) throw invalid('Choose a topic.');
    const memory = await this.options.plugins().use('memory');
    for (const { id, group } of await this.items(scope, memoryId)) {
      if (isIn(partsOf(group ?? ''), gone)) await memory.delete(scope, id);
    }
    kept[memoryId] = (kept[memoryId] ?? []).filter((one) => !isIn(partsOf(one), gone));
    await this.keep(scope, kept);
  }

  /** Tells an agent what goes in each of its memories, where the runtime does not know. */
  async describe(scope: Scope, places: MemoryPlace[]): Promise<MemoryPlace[]> {
    const { workspaceId, agentId } = this.options.scopes.check(scope);
    const main = await this.options.main.id(workspaceId);
    const isMain = agentId !== undefined && agentId === main;
    const kept = await this.all(workspaceId);
    const sorted = places.some(({ id }) => id in kept);
    const memory = sorted ? await this.options.plugins().use('memory') : undefined;
    const items = memory ? await everything(memory, scope) : [];
    return places.map((place) => {
      const own = isMain && place.id === main;
      let about: string | undefined;
      if (own) {
        about =
          'everything about the user, such as who they are, their life and what they prefer, and how you should do your work. Only you can see it';
      } else if (isMain && place.id === sharedMemory && places.some(({ id }) => id === main)) {
        about =
          'only what every agent needs for its work. Nothing about the user themselves, which goes in your own memory';
      }
      if (place.id in kept) {
        const topics = topicsOf([
          ...kept[place.id]!,
          ...items.filter((item) => memoryOf(item) === place.id).map(({ group = '' }) => group),
        ]);
        const known =
          topics.length > 0 ? ` Its topics: ${topics.slice(0, mostTold).join('; ')}.` : '';
        about = `${about ?? 'what fits one of its topics'}. It is sorted in topics: give the group as the whole way to one, such as "Clients${between}Acme".${known}`;
      }
      return {
        ...place,
        ...(about !== undefined && { about }),
        ...(own && { usual: true }),
      };
    });
  }

  private async items(scope: Scope, memoryId: Id) {
    const memory = await this.options.plugins().use('memory');
    return (await everything(memory, scope)).filter((item) => memoryOf(item) === memoryId);
  }

  private async kept(scope: Scope, memoryId: Id): Promise<Kept> {
    const workspaceId = this.person(scope);
    const places = await this.options.memories.list(scope);
    if (!places.some(({ id }) => id === memoryId)) {
      throw new PluginFailure('not_found', 'That memory does not exist.');
    }
    return this.all(workspaceId);
  }

  private async keep(scope: Scope, kept: Kept): Promise<void> {
    await setOption(this.options.db, this.person(scope), option, kept);
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can change the topics of a memory.');
    }
    return workspaceId;
  }
}

/** The parts of a topic the person gives. */
function fit(topic: string): string[] {
  const parts = partsOf(topic);
  if (parts.length === 0) throw invalid('A topic needs a name.');
  if (parts.join(between).length > longestGroup) {
    throw invalid('That is too long. Use a shorter name, or fewer topics inside each other.');
  }
  return parts;
}

/** Every topic there is, also those that only have others in them. */
function topicsOf(groups: string[]): string[] {
  const all = new Map<string, string>();
  for (const group of groups) {
    const parts = partsOf(group);
    for (let to = 1; to <= parts.length; to++) {
      const topic = parts.slice(0, to).join(between);
      if (!all.has(topic.toLowerCase())) all.set(topic.toLowerCase(), topic);
    }
  }
  return [...all.values()].sort((a, b) => a.localeCompare(b));
}
