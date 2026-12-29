import { randomUUID } from 'node:crypto';
import {
  type Agent,
  type Id,
  isAboutYou,
  type Memory,
  type MemoryItem,
  memoryOf,
  placeIn,
  type MemoryPlace,
  ownMemory,
  PluginFailure,
  type Scope,
  sharedMemory,
} from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { Plugins } from '../plugins.js';
import type { Scopes } from './scopes.js';

const option = 'memory.named';
const most = 100;
/** What every job is told about the person must stay short. */
const mostAboutUser = 50;

type Named = { id: Id; name: string };

export interface MemoriesOptions {
  db: Database;
  scopes: Scopes;
  plugins: () => Plugins;
}

/** Every item, page after page. */
export async function everything(memory: Memory, scope: Scope): Promise<MemoryItem[]> {
  const items: MemoryItem[] = [];
  let after: string | undefined;
  do {
    const page = await memory.list(scope, after === undefined ? {} : { after });
    items.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  return items;
}

/** The memories an agent is attached to. Without a choice, its own and the shared one. */
const attached = ({ id, memoryIds = [ownMemory, sharedMemory] }: Agent): Id[] => [
  ...new Set(memoryIds.map((one) => (one === ownMemory ? id : one))),
];

/**
 * Which memories there are, and which each agent may use: one that is shared, one for each agent,
 * and those the person adds. The memory plugin keeps what is in them.
 */
export class Memories {
  /** So that two changes to the list do not undo each other. */
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: MemoriesOptions) {}

  async list(scope: Scope): Promise<MemoryPlace[]> {
    const { workspaceId } = this.options.scopes.check(scope);
    const agents = await (await this.options.plugins().use('agents')).list(scope);
    const place = (id: Id, name: string, kind: MemoryPlace['kind']): MemoryPlace => ({
      id,
      name,
      kind,
      agentIds: agents.filter((agent) => attached(agent).includes(id)).map((agent) => agent.id),
    });
    const named = await this.named(workspaceId);
    return [
      place(sharedMemory, 'Shared', 'shared'),
      ...agents.map(({ id, name }) => place(id, name, 'agent')),
      ...named.map(({ id, name }) => place(id, name, 'named')),
    ];
  }

  /** Those of the agent that a scope is for. */
  async forAgent(scope: Scope): Promise<MemoryPlace[]> {
    const { agentId } = this.options.scopes.check(scope);
    if (agentId === undefined) return [];
    return (await this.list(scope)).filter(({ agentIds }) => agentIds.includes(agentId));
  }

  /** What was saved about the person themselves, newest first. */
  async aboutUser(scope: Scope): Promise<string[]> {
    const items = await everything(await this.options.plugins().use('memory'), scope);
    const corrected = new Set(items.map(({ corrects }) => corrects));
    return items
      .filter((item) => isAboutYou(item) && !corrected.has(item.id))
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
      .slice(0, mostAboutUser)
      .map(({ text }) => text);
  }

  /** The memory plugin, held to the memories of the agent that a call is for. */
  guard(memory: Memory): Memory {
    const ids = async (scope: Scope) =>
      scope.agentId === undefined ? undefined : (await this.forAgent(scope)).map(({ id }) => id);
    const within = (allowed: Id[] | undefined, item: Pick<MemoryItem, 'layer' | 'ownerId'>) =>
      allowed === undefined || allowed.includes(memoryOf(item));
    const check = async (scope: Scope, id: Id) => {
      const allowed = await ids(scope);
      if (allowed === undefined) return;
      const item = (await everything(memory, scope)).find((one) => one.id === id);
      if (!item || !within(allowed, item)) {
        throw new PluginFailure('not_found', 'That memory does not exist.');
      }
    };
    return {
      ...memory,
      save: async (scope, item) => {
        const allowed = await ids(scope);
        if (!within(allowed, item)) {
          throw new PluginFailure('not_allowed', 'This agent is not attached to that memory.');
        }
        if (item.corrects !== undefined) await check(scope, item.corrects);
        return memory.save(scope, item);
      },
      recall: async (scope, about, limit, from) => {
        const allowed = await ids(scope);
        const wanted = allowed && from ? from.filter((id) => allowed.includes(id)) : allowed;
        const found = await memory.recall(scope, about, limit, wanted ?? from);
        // Also when the plugin does not know that there can be several.
        return found.filter((item) => within(wanted, item));
      },
      list: async (scope, filter) => {
        const allowed = await ids(scope);
        const page = await memory.list(scope, filter);
        return { ...page, items: page.items.filter((item) => within(allowed, item)) };
      },
      update: async (scope, id, text, group) => {
        await check(scope, id);
        return memory.update(scope, id, text, group);
      },
      delete: async (scope, id) => {
        await check(scope, id);
        await memory.delete(scope, id);
      },
      import: async (scope, items) => {
        if (scope.agentId !== undefined) {
          throw new PluginFailure('not_allowed', 'Only you can take in memories.');
        }
        return memory.import(scope, items);
      },
      export: (scope) => {
        const allowed = ids(scope);
        return (async function* () {
          for await (const item of memory.export(scope))
            if (within(await allowed, item)) yield item;
        })();
      },
    };
  }

  async add(scope: Scope, name: string): Promise<Id> {
    const id = randomUUID();
    const chosen = await this.free(scope, name);
    await this.change(scope, (all) => {
      if (all.length >= most) throw new PluginFailure('invalid', 'There are too many memories.');
      return [...all, { id, name: chosen }];
    });
    return id;
  }

  async rename(scope: Scope, id: Id, name: string): Promise<void> {
    const chosen = await this.free(scope, name, id);
    await this.change(scope, (all) => {
      if (!all.some((one) => one.id === id)) throw noMemory();
      return all.map((one) => (one.id === id ? { id, name: chosen } : one));
    });
  }

  /** With all that is in it. The shared one, and that of an agent that is there, always stay. */
  async delete(scope: Scope, id: Id): Promise<void> {
    this.person(scope);
    const found = (await this.list(scope)).find((one) => one.id === id);
    if (found?.kind !== 'named') throw noMemory();
    const memory = await this.options.plugins().use('memory');
    // Taken off first, so that nothing is added to it meanwhile.
    await this.change(scope, (all) => all.filter((one) => one.id !== id));
    for (const item of await everything(memory, scope)) {
      if (memoryOf(item) === id) await memory.delete(scope, item.id);
    }
  }

  /** Moves one item to another memory, just as it is. */
  async move(scope: Scope, itemId: Id, to: Id): Promise<void> {
    this.person(scope);
    const memory = await this.options.plugins().use('memory');
    const items = await everything(memory, scope);
    const item = items.find(({ id }) => id === itemId);
    if (!item) throw noMemory();
    const place = await this.place(scope, to);
    // What it corrected goes along, or it would come back where it was.
    const moving: MemoryItem[] = [];
    for (let next: MemoryItem | undefined = item; next && !moving.includes(next);) {
      moving.push(next);
      const before: Id | undefined = next.corrects;
      next = items.find(({ id }) => id === before);
    }
    await memory.import(
      scope,
      (async function* () {
        for (const one of moving) yield { ...one, ...place };
      })(),
    );
  }

  /** How an item says that it is in a memory. */
  async place(scope: Scope, id: Id): Promise<Pick<MemoryItem, 'layer' | 'ownerId'>> {
    const found = (await this.list(scope)).find((one) => one.id === id);
    if (!found) throw noMemory();
    return placeIn(found);
  }

  /** Before an agent is deleted: what it remembers stays, as a memory with its name. */
  async keepOf(scope: Scope, agentId: Id): Promise<void> {
    this.person(scope);
    const agent = await (await this.options.plugins().use('agents')).get(scope, agentId);
    const memory = await this.options
      .plugins()
      .use('memory')
      .catch(() => undefined);
    if (!agent || !memory) return;
    const used = (await everything(memory, scope)).some((item) => memoryOf(item) === agentId);
    if (!used) return;
    await this.change(scope, (all) =>
      all.some(({ id }) => id === agentId) ? all : [...all, { id: agentId, name: agent.name }],
    );
  }

  /** Gives a name to memories that have none, such as those taken in from another the product. */
  async adopt(scope: Scope, name: string): Promise<void> {
    this.person(scope);
    const memory = await this.options.plugins().use('memory');
    const known = (await this.list(scope)).map(({ id }) => id);
    const lost = [...new Set((await everything(memory, scope)).map(memoryOf))].filter(
      (id) => !known.includes(id),
    );
    if (lost.length === 0) return;
    await this.change(scope, (all) => {
      const added = [...all];
      for (const id of lost) {
        if (added.some((one) => one.id === id)) continue;
        let free = name;
        for (let n = 2; added.some((one) => one.name === free); n++) free = `${name} ${n}`;
        added.push({ id, name: free });
      }
      return added;
    });
  }

  private async named(workspaceId: Id): Promise<Named[]> {
    return (await getOption<Named[]>(this.options.db, workspaceId, option)) ?? [];
  }

  private async free(scope: Scope, given: string, except?: Id): Promise<string> {
    this.person(scope);
    const name = given.trim();
    if (name === '') throw new PluginFailure('invalid', 'A memory needs a name.');
    const taken = (await this.list(scope)).some(
      (one) => one.id !== except && one.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new PluginFailure('invalid', `There is already a memory called "${name}".`);
    return name;
  }

  private change(scope: Scope, work: (all: Named[]) => Named[]): Promise<void> {
    const workspaceId = this.person(scope);
    const next = this.changing
      .catch(() => {})
      .then(async () => {
        const all = work(await this.named(workspaceId));
        await setOption(this.options.db, workspaceId, option, all);
      });
    this.changing = next;
    return next;
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can change which memories there are.');
    }
    return workspaceId;
  }
}

const noMemory = () => new PluginFailure('not_found', 'That memory does not exist.');
