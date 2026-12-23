import {
  type Agent,
  type Agents,
  type Core,
  definePlugin,
  healthy,
  type Id,
  type LeftBehind,
  PluginFailure,
  type Scope,
  type Skill,
} from '@netrobot/plugin-sdk';
import { templates } from './templates.js';

/** One kind of record in the core's store. */
function records<T extends { id: Id }>(core: Core, collection: string) {
  async function* each(scope: Scope): AsyncGenerator<T> {
    let after: string | undefined;
    do {
      const page = await core.store.find(scope, collection, after === undefined ? {} : { after });
      for (const { value } of page.items) yield value as unknown as T;
      after = page.next;
    } while (after !== undefined);
  }
  return {
    each,
    all: (scope: Scope) => Array.fromAsync(each(scope)),
    get: async (scope: Scope, id: Id) =>
      (await core.store.get(scope, collection, id)) as T | undefined,
    async put(scope: Scope, item: T): Promise<T> {
      await core.store.put(scope, collection, item.id, item as never);
      return item;
    },
    delete: (scope: Scope, id: Id) => core.store.delete(scope, collection, id),
  };
}

function complete<T extends Omit<Agent, 'id'>>(agent: T): T {
  if (!agent.name?.trim()) throw new PluginFailure('invalid', 'An agent needs a name.');
  return agent;
}

function agents(core: Core): Agents {
  const made = records<Agent>(core, 'agents');
  const skills = records<Skill>(core, 'skills');
  const changed = (scope: Scope, agentId: Id) =>
    core.events.emit(scope, 'agent.changed', { agentId });

  async function add(scope: Scope, agent: Omit<Agent, 'id'>) {
    const saved = await made.put(scope, { ...complete(agent), id: crypto.randomUUID() });
    await changed(scope, saved.id);
    return saved;
  }

  return {
    ...healthy,
    list: made.all,
    get: made.get,
    async create(scope, from) {
      if (!('templateId' in from)) return add(scope, from);
      const template = templates.find(({ templateId }) => templateId === from.templateId);
      if (!template) throw new PluginFailure('not_found', 'There is no such template.');
      const { templateId: _, ...agent } = template;
      return add(scope, structuredClone(agent));
    },
    async update(scope, id, change) {
      const agent = await made.get(scope, id);
      if (!agent) throw new PluginFailure('not_found', 'That agent does not exist.');
      const saved = await made.put(scope, complete({ ...agent, ...change, id }));
      await changed(scope, id);
      return saved;
    },
    async delete(scope, id) {
      await made.delete(scope, id);
      await changed(scope, id);
    },
    templates: async () => structuredClone(templates),
    skills: skills.all,
    async saveSkill(scope, skill) {
      const saved = await skills.put(scope, { ...skill, id: skill.id ?? crypto.randomUUID() });
      await core.events.emit(scope, 'skill.changed', { skillId: saved.id });
      return saved;
    },
    async deleteSkill(scope, id) {
      await skills.delete(scope, id);
      await core.events.emit(scope, 'skill.changed', { skillId: id });
    },
    export: made.each,
    async import(scope, items) {
      let moved = 0;
      const left: LeftBehind[] = [];
      for await (const agent of items) {
        try {
          await made.put(scope, complete(agent));
          moved++;
        } catch (error) {
          left.push({ id: agent.id, reason: (error as Error).message });
        }
      }
      return { moved, left };
    },
  };
}

export function standardAgents() {
  return definePlugin('agents', { start: async (core) => agents(core), stop: async () => {} });
}

export default standardAgents();
