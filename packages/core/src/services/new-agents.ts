import type { Agent, Scope } from '@netro-runtime/contracts';
import { PluginFailure } from '@netro-runtime/contracts';
import type { Costs, PluginPackage, Plugins, Scopes } from '@netro-runtime/core';
import type { AgentDraft, AgentIdea } from '@netrobot/api';
import type { Artefacts } from './artefacts.js';
import type { Documents } from './documents.js';
import type { MainAgent } from './main-agent.js';
import type { Scheduler } from './scheduler.js';
import type { Team } from './team.js';

export interface NewAgentsOptions {
  scopes: Scopes;
  packages: PluginPackage[];
  plugins: () => Plugins;
  costs: () => Costs;
  main: MainAgent;
  team: Team;
  documents: Documents;
  artefacts: Artefacts;
  scheduler: Scheduler;
}

const text = (value: unknown, most: number) =>
  typeof value === 'string' ? value.trim().slice(0, most) : '';

const drafterRules = (
  tools: string,
) => `You set up AI agents for a person. From what they describe, \
write one agent. Answer with one JSON object and nothing else, with these fields:
- "name": two or three words, for what it does. Not a person's name.
- "role": one line that says what it does for the person.
- "avatar": one emoji.
- "instructions": what the agent has to do, written to the agent as "you", in plain words. Say what \
to do, in which order, what a good answer looks like, and what it must never do or make up. Use the \
person's own details. 80 to 250 words, with "-" for lists.
- "tools": the ids it needs, only from this list, and an empty list if it needs none:
${tools}
- "schedule": only if the person wants it to work by itself at set times: {"cron": five fields, \
"task": what it is asked each time}. Leave it out otherwise.
Write in the language the person uses.`;

const noTools = `This is a test before the agent is made. You have no tools, no memory and no files \
yet. If you would need one, say what you would do with it.`;

type Told = Pick<AgentDraft, 'instructions' | 'settings' | 'model'>;

/** The instructions, with what the person filled in after them. */
function whole({ instructions, settings = [] }: Told): string {
  const lines = settings
    .filter(({ value }) => value.trim() !== '')
    .map(({ label, value }) => `- ${label}: ${value.trim()}`);
  return lines.length === 0
    ? instructions
    : `${instructions.trimEnd()}\n\n# Settings\n\n${lines.join('\n')}`;
}

/** Making an agent, from the first idea until everything it needs is given to it. */
export class NewAgents {
  constructor(private readonly options: NewAgentsOptions) {}

  /** Makes it whole or not at all. A schedule is saved switched off, for the person to turn on. */
  async make(scope: Scope, draft: AgentDraft): Promise<Agent> {
    this.person(scope);
    const { team, documents, artefacts, scheduler } = this.options;
    if (draft.name.trim() === '') throw new PluginFailure('invalid', 'An agent needs a name.');
    this.known(draft.model);
    const agent = await team.create(scope, {
      name: draft.name.trim(),
      role: draft.role,
      ...(draft.avatar && { avatar: draft.avatar }),
      instructions: whole(draft),
      model: draft.model,
      gatewayIds: draft.gatewayIds,
      memoryIds: draft.memoryIds,
      skillIds: [],
    });
    try {
      if (draft.libraryIds.length > 0) {
        await documents.giveAgent(scope, agent.id, draft.libraryIds, draft.libraryFolders);
      }
      if (draft.artefacts) await artefacts.giveAgent(scope, agent.id, draft.artefacts);
      if (draft.schedule) {
        const { cron, task, timeZone } = draft.schedule;
        await scheduler.save(scope, {
          name: agent.name.slice(0, 60),
          on: { type: 'time', cron, timeZone },
          start: { type: 'agent', agentId: agent.id, text: task },
          paused: true,
        });
      }
      // Last, as one that was made could not be taken back.
      if (draft.newMemory?.trim()) {
        const id = await team.addMemory(scope, draft.newMemory.trim());
        await team.assign(scope, id, [agent.id]);
      }
    } catch (error) {
      await documents.forgetAgent(scope.workspaceId, agent.id);
      await artefacts.forgetAgent(scope.workspaceId, agent.id);
      await team.delete(scope, agent.id);
      throw error;
    }
    return agent;
  }

  /** Netro writes an agent from what the person says. Nothing is made yet. */
  async draft(scope: Scope, wish: string): Promise<AgentIdea> {
    this.person(scope);
    const tools = this.options.packages
      .map(({ manifest }) => manifest)
      .filter(({ type, id }) => type === 'tools' && id !== 'netrobot');
    const list = tools.map(({ id, description }) => `- ${id}: ${description}`).join('\n');
    const model = await this.model(scope);
    if (!model) throw new PluginFailure('invalid', 'Choose an AI model for Netro first.');
    const said = await this.ask(scope, model, [
      { role: 'system', text: drafterRules(list) },
      { role: 'user', text: wish },
    ]);
    const idea = parsed(said);
    const [name, instructions] = [text(idea.name, 60), text(idea.instructions, 20_000)];
    if (name === '' || instructions === '') {
      throw new PluginFailure(
        'failed',
        'That did not work out. Say it in other words, or try again.',
      );
    }
    const wanted = Array.isArray(idea.tools) ? idea.tools : [];
    const { cron, task } = (idea.schedule ?? {}) as { cron?: unknown; task?: unknown };
    const when = text(cron, 100);
    const what = text(task, 2000);
    return {
      name,
      role: text(idea.role, 200),
      avatar: text(idea.avatar, 8),
      instructions,
      tools: tools.filter(({ id }) => wanted.includes(id)).map(({ id, name }) => ({ id, name })),
      ...(/^\S+( \S+){4}$/.test(when) && what && { schedule: { cron: when, task: what } }),
    };
  }

  /** One answer from an agent that is not made yet. It has nothing it could act with. */
  async try(
    scope: Scope,
    agent: Told,
    messages: { from: 'person' | 'agent'; text: string }[],
  ): Promise<string> {
    this.person(scope);
    const answer = await this.ask(scope, agent.model, [
      { role: 'system', text: `${whole(agent)}\n\n${noTools}` },
      ...messages.map(({ from, text }) => ({
        role: from === 'person' ? ('user' as const) : ('assistant' as const),
        text,
      })),
    ]);
    if (answer.trim() === '') {
      throw new PluginFailure('failed', 'The AI model gave no answer. Try again.');
    }
    return answer;
  }

  private async ask(
    scope: Scope,
    model: AgentDraft['model'],
    messages: { role: 'system' | 'user' | 'assistant'; text: string }[],
  ): Promise<string> {
    const plugin = await this.options.plugins().use('models', model.pluginId);
    const models = this.options.costs().meter(model.pluginId, plugin);
    let answer = '';
    for await (const part of models.run(scope, { model: model.model, messages, tools: [] })) {
      if (part.type === 'text') answer += part.text;
    }
    return answer;
  }

  /** So that no agent is made with a platform that is not there. */
  private known({ pluginId }: AgentDraft['model']): void {
    const all = this.options.plugins().status();
    if (!all.some(({ type, id }) => type === 'models' && id === pluginId)) {
      throw new PluginFailure('not_found', 'That AI platform is not in NetroBot.');
    }
  }

  /** The one Netro uses, or else any other agent. */
  private async model(scope: Scope): Promise<Agent['model']> {
    const main = await this.options.main.find(scope);
    if (main?.model) return main.model;
    const agents = await this.options.plugins().use('agents');
    return (await agents.list(scope)).find(({ model }) => model)?.model;
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can make agents.');
    }
  }
}

/** The JSON in an answer, which some models put words or marks around. */
function parsed(answer: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(
      answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1),
    );
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
