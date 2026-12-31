import {
  type Agent,
  type Id,
  ownMemory,
  PluginFailure,
  type Scope,
} from '@netro-runtime/contracts';
import type { Memories, Plugins, Scopes } from '@netro-runtime/core';
import { type MainAgent, mainTools } from './main-agent.js';
import { withSkills } from './skill-text.js';

type NewAgent = Omit<Agent, 'id'>;

export interface TeamOptions {
  scopes: Scopes;
  plugins: () => Plugins;
  memories: Memories;
  main: MainAgent;
}

const usual = [ownMemory, 'shared'];
const no = (message: string) => new PluginFailure('not_allowed', message);

/**
 * Every change to the agents goes through here, so that Netro stays what it is. It cannot be
 * renamed or deleted, only it has skills and can change NetroBot, it uses every memory, and no
 * other agent uses its own.
 */
export class Team {
  constructor(private readonly options: TeamOptions) {}

  /** Without a template, or as a change to what the template gives. */
  async create(scope: Scope, agent: Partial<NewAgent>, templateId?: string): Promise<Agent> {
    await this.fits(scope, agent);
    const agents = await this.agents();
    const blank = { name: '', role: '', instructions: '', gatewayIds: [], skillIds: [] };
    let made: Agent;
    if (templateId === undefined) made = await agents.create(scope, { ...blank, ...agent });
    else {
      const { id } = await agents.create(scope, { templateId });
      made = await agents.update(scope, id, agent);
    }
    await this.share(scope);
    return made;
  }

  async update(scope: Scope, id: Id, change: Partial<NewAgent>): Promise<Agent> {
    const agents = await this.agents();
    const main = await this.options.main.find(scope);
    if (id !== main?.id) {
      await this.fits(scope, change);
      return agents.update(scope, id, change);
    }
    if (change.name !== undefined && change.name !== main.name) {
      throw no(`${main.name} always keeps its name.`);
    }
    // Which memories it uses is not a choice, and this may hold an older list of them.
    const { memoryIds: _, ...rest } = change;
    return agents.update(scope, id, rest);
  }

  /** What it remembers stays, as a memory with its name. */
  async delete(scope: Scope, id: Id): Promise<void> {
    await this.mayDelete(scope, id);
    await this.options.memories.keepOf(scope, id);
    await (await this.agents()).delete(scope, id);
    await this.share(scope);
  }

  async mayDelete(scope: Scope, id: Id): Promise<void> {
    const main = await this.options.main.find(scope);
    if (id === main?.id) throw no(`${main.name} cannot be deleted.`);
  }

  async addMemory(scope: Scope, name: string): Promise<Id> {
    const id = await this.options.memories.add(scope, name);
    await this.share(scope);
    return id;
  }

  /** Sets which agents use a memory. Netro uses each one anyway. */
  async assign(scope: Scope, memoryId: Id, agentIds: Id[]): Promise<void> {
    this.person(scope);
    const places = await this.options.memories.list(scope);
    if (!places.some(({ id, kind }) => id === memoryId && kind !== 'project')) {
      throw new PluginFailure('not_found', 'That memory does not exist.');
    }
    const main = await this.options.main.find(scope);
    if (memoryId === main?.id) throw no(`Only ${main.name} uses its own memory.`);
    const agents = await this.agents();
    for (const agent of await agents.list(scope)) {
      if (agent.id === main?.id) continue;
      const { id, memoryIds = usual } = agent;
      const named = [memoryId, ...(memoryId === id ? [ownMemory] : [])];
      const has = memoryIds.some((one) => named.includes(one));
      if (has === agentIds.includes(id)) continue;
      await agents.update(scope, id, {
        memoryIds: has
          ? memoryIds.filter((one) => !named.includes(one))
          : [...memoryIds, memoryId === id ? ownMemory : memoryId],
      });
    }
  }

  /**
   * On each start, as an older version or an older backup may have left it. The text of the
   * skills of other agents goes into their instructions, so that they work as before.
   */
  async settle(scope: Scope): Promise<void> {
    const main = await this.options.main.find(scope);
    if (!main) return;
    const agents = await this.agents();
    if (main.name !== this.options.main.name) {
      await agents.update(scope, main.id, { name: this.options.main.name });
    }
    const skills = await agents.skills(scope);
    const managing = await this.managing(scope);
    for (const agent of await agents.list(scope)) {
      if (agent.id === main.id) continue;
      const { id, skillIds, memoryIds, gatewayIds, instructions } = agent;
      const change: Partial<NewAgent> = {};
      if (skillIds.length > 0) {
        const own = skills.filter((skill) => skillIds.includes(skill.id));
        change.instructions = withSkills(instructions, own);
        change.skillIds = [];
      }
      if (memoryIds?.includes(main.id)) {
        change.memoryIds = memoryIds.filter((one) => one !== main.id);
      }
      if (gatewayIds.some((one) => managing.includes(one))) {
        change.gatewayIds = gatewayIds.filter((one) => !managing.includes(one));
      }
      if (Object.keys(change).length > 0) await agents.update(scope, id, change);
    }
    await this.share(scope);
  }

  /** Netro uses every memory there is. That of a project comes and goes with its chats. */
  async share(scope: Scope): Promise<void> {
    const main = await this.options.main.find(scope);
    if (!main) return;
    const wanted = (await this.options.memories.list(scope))
      .filter(({ kind }) => kind !== 'project')
      .map(({ id }) => (id === main.id ? ownMemory : id));
    const now = main.memoryIds ?? [];
    if (wanted.length === now.length && wanted.every((id) => now.includes(id))) return;
    await (await this.agents()).update(scope, main.id, { memoryIds: wanted });
  }

  /** Whether an agent other than Netro may be like this. */
  private async fits(scope: Scope, change: Partial<NewAgent>): Promise<void> {
    const { skillIds, memoryIds, gatewayIds } = change;
    const main = await this.options.main.find(scope);
    if (!main) return;
    if (skillIds && skillIds.length > 0) {
      throw no(`Only ${main.name} has skills. Other agents work from their instructions.`);
    }
    if (memoryIds?.includes(main.id)) throw no(`Only ${main.name} uses its own memory.`);
    if (gatewayIds && gatewayIds.length > 0) {
      const own = await this.managing(scope);
      if (gatewayIds.some((id) => own.includes(id))) throw no(`Only ${main.name} runs NetroBot.`);
    }
  }

  /** The gateways that can change NetroBot itself. */
  private async managing(scope: Scope): Promise<Id[]> {
    const gateways = await this.options.plugins().use('gateways');
    return (await gateways.list(scope))
      .filter(({ tools }) => tools.some(({ pluginId }) => pluginId === mainTools))
      .map(({ id }) => id);
  }

  private agents() {
    return this.options.plugins().use('agents');
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw no('Only you can change which agents use a memory.');
    }
  }
}
