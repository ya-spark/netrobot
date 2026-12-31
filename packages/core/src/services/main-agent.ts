import type { Agent, Id, Scope } from '@netro-runtime/contracts';
import {
  type Database,
  getOption,
  type PluginPackage,
  type Plugins,
  setOption,
} from '@netro-runtime/core';
import { starters } from './starters.js';

export const mainTools = 'netrobot-manage';
const option = 'mainAgent';
const name = 'Netro';

const instructions = `You are the user's main assistant in NetroBot. Talk plainly and briefly.
Use your tools to look things up, to pass a simple task to the agent that fits it, and to set
NetroBot up for the user. If no agent fits a task, offer to create one, and offer a starter
agent when one fits. Changes wait for the user to press a button in NetroBot: say so, and never
say a change is made when a tool says it is waiting. Typing yes in chat does not count.`;

export interface MainOptions {
  db: Database;
  packages: PluginPackage[];
  plugins: () => Plugins;
  defaultGateway: (scope: Scope) => Promise<Id>;
}

/** The one assistant that can run NetroBot for the person. */
export class MainAgent {
  /** The same for everyone, whatever it was called before. */
  readonly name = name;

  constructor(private readonly options: MainOptions) {}

  id(workspaceId: Id): Promise<Id | undefined> {
    return getOption<string>(this.options.db, workspaceId, option);
  }

  /** Whether the tools it needs are here at all. */
  possible(): boolean {
    return this.options.packages.some(({ manifest }) => manifest.id === mainTools);
  }

  /** It, if it is there. */
  async find(scope: Scope): Promise<Agent | undefined> {
    const id = await this.id(scope.workspaceId);
    if (id === undefined) return undefined;
    return (await this.options.plugins().use('agents')).get(scope, id);
  }

  /** Makes it, or gives back the one there is. */
  async make(scope: Scope): Promise<Agent> {
    const agents = await this.options.plugins().use('agents');
    const found = await this.find(scope);
    if (found) return found;
    const gateways = await this.options.plugins().use('gateways');
    const own = 'NetroBot itself';
    const gateway =
      (await gateways.list(scope)).find((one) => one.name === own) ??
      (await gateways.save(scope, { name: own, tools: [{ pluginId: mainTools }] }));
    const usual = await this.options.defaultGateway(scope);
    // Made again, it still has the starter skills that the user kept.
    const skills = (await agents.skills(scope)).filter(({ name }) =>
      starters.some((starter) => starter.name === name),
    );
    // Before the user has chosen one, no agent has a model.
    const model = (await agents.list(scope)).find((agent) => agent.model)?.model;
    const agent = await agents.create(scope, {
      name,
      role: 'Main assistant',
      instructions,
      gatewayIds: [gateway.id, usual],
      skillIds: skills.map(({ id }) => id),
      ...(model && { model }),
    });
    await setOption(this.options.db, scope.workspaceId, option, agent.id);
    return agent;
  }
}
