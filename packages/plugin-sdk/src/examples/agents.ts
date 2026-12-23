import type { Agent, Agents, Core, Skill, Template } from '../index.js';
import { healthy, PluginFailure } from '../index.js';
import { records } from './records.js';

const templates: Template[] = [
  {
    templateId: 'helper',
    name: 'Helper',
    role: 'Assistant',
    instructions: 'Help with whatever is asked.',
    gatewayIds: [],
    skillIds: [],
  },
];

export async function exampleAgents(core: Core): Promise<Agents> {
  const agents = records<Agent>(core.store, 'agents');
  const skills = records<Skill>(core.store, 'skills');
  return {
    ...healthy,
    list: agents.all,
    get: agents.get,
    async create(scope, from) {
      if (!('templateId' in from)) return agents.save(scope, from);
      const template = templates.find(({ templateId }) => templateId === from.templateId);
      if (!template) throw new PluginFailure('not_found', 'There is no such template.');
      const { templateId: _, ...agent } = template;
      return agents.save(scope, agent);
    },
    async update(scope, id, change) {
      const agent = await agents.get(scope, id);
      if (!agent) throw new PluginFailure('not_found', 'That agent does not exist.');
      return agents.put(scope, { ...agent, ...change, id });
    },
    delete: agents.delete,
    templates: async () => templates,
    skills: skills.all,
    saveSkill: skills.save,
    deleteSkill: skills.delete,
    export: agents.each,
    import: agents.import,
  };
}
