import type { Agent, Id, Scope } from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { PluginPackage } from '../packages.js';
import type { Plugins } from '../plugins.js';
import { starters } from './starters.js';

export const mainTools = 'netrobot-manage';
const webTools = 'web';
const option = 'mainAgent';

const instructions = `You are the user's main assistant in NetroBot. Talk plainly and briefly.
Use your tools to look things up, to pass a simple task to the agent that fits it, and to set
NetroBot up for the user. If no agent fits a task, offer to create one, and offer a starter
agent when one fits. Changes wait for the user to press a button in NetroBot: say so, and never
say a change is made when a tool says it is waiting. Typing yes in chat does not count.`;

export interface MainOptions {
  db: Database;
  packages: PluginPackage[];
  plugins: () => Plugins;
}

/** The one assistant that can run NetroBot for the person. */
export class MainAgent {
  constructor(private readonly options: MainOptions) {}

  id(workspaceId: Id): Promise<Id | undefined> {
    return getOption<string>(this.options.db, workspaceId, option);
  }

  /** Whether the tools it needs are here at all. */
  possible(): boolean {
    return this.options.packages.some(({ manifest }) => manifest.id === mainTools);
  }

  /** The gateway that lets an agent search and read the web, made if there is none. */
  async web(scope: Scope): Promise<Id | undefined> {
    const plugins = this.options.plugins();
    if (!plugins.status().some(({ id }) => id === webTools)) return undefined;
    const gateways = await plugins.use('gateways');
    const only = (await gateways.list(scope)).find(
      ({ tools }) => tools.length === 1 && tools[0]!.pluginId === webTools,
    );
    return (only ?? (await gateways.save(scope, { name: 'Web', tools: [{ pluginId: webTools }] })))
      .id;
  }

  /** Makes it, or gives back the one there is. */
  async make(scope: Scope): Promise<Agent> {
    const agents = await this.options.plugins().use('agents');
    const before = await this.id(scope.workspaceId);
    const found = before === undefined ? undefined : await agents.get(scope, before);
    if (found) return found;
    const gateways = await this.options.plugins().use('gateways');
    const name = 'NetroBot itself';
    const gateway =
      (await gateways.list(scope)).find((one) => one.name === name) ??
      (await gateways.save(scope, { name, tools: [{ pluginId: mainTools }] }));
    const web = await this.web(scope);
    // Made again, it still has the starter skills that the user kept.
    const skills = (await agents.skills(scope)).filter(({ name }) =>
      starters.some((starter) => starter.name === name),
    );
    const agent = await agents.create(scope, {
      name: 'Netro',
      role: 'Main assistant',
      instructions,
      gatewayIds: [gateway.id, ...(web === undefined ? [] : [web])],
      skillIds: skills.map(({ id }) => id),
    });
    await setOption(this.options.db, scope.workspaceId, option, agent.id);
    return agent;
  }
}
