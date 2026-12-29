import { type Id, PluginFailure, type Scope } from '@netrobot/contracts';
import type { GatewayView } from '@netrobot/contracts/api';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { Plugins } from '../plugins.js';

const webTools = 'web';
const option = 'defaultGateway';

export interface GatewaysOptions {
  db: Database;
  plugins: () => Plugins;
  /** The main assistant, which the default gateway belongs to. */
  main: (workspaceId: Id) => Promise<Id | undefined>;
}

/** The gateway every workspace has from the start, and what only the core knows about the rest. */
export class GatewayService {
  constructor(private readonly options: GatewaysOptions) {}

  /** The default one first. */
  async list(scope: Scope): Promise<GatewayView[]> {
    const all = await (await this.options.plugins().use('gateways')).list(scope);
    const id = await this.id(scope);
    return all
      .map((gateway) => ({ ...gateway, isDefault: gateway.id === id }))
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }

  async delete(scope: Scope, id: Id): Promise<void> {
    if (id === (await this.id(scope))) {
      throw new PluginFailure('invalid', 'The default gateway stays. You can empty it instead.');
    }
    await (await this.options.plugins().use('gateways')).delete(scope, id);
  }

  /**
   * Makes the default gateway if there is none, with web search in it, and gives it to the main
   * assistant. From then on it is the user's to change.
   */
  async default(scope: Scope): Promise<Id> {
    const plugins = this.options.plugins();
    const gateways = await plugins.use('gateways');
    const all = await gateways.list(scope);
    const before = await this.id(scope);
    if (before !== undefined && all.some(({ id }) => id === before)) return before;

    const name = 'Netro gateway';
    // Made when a search key was added, before there was a default.
    const web = all.find(
      (one) => one.name === 'Web' && one.tools.length === 1 && one.tools[0]!.pluginId === webTools,
    );
    const account = all.flatMap(({ tools }) => tools).find(({ pluginId }) => pluginId === webTools);
    const here = plugins.status().some(({ id }) => id === webTools);
    const { id } = await gateways.save(
      scope,
      web ? { ...web, name } : { name, tools: here ? [account ?? { pluginId: webTools }] : [] },
    );
    const main = await this.options.main(scope.workspaceId);
    const agents = await plugins.use('agents');
    const agent = main === undefined ? undefined : await agents.get(scope, main);
    if (agent && !agent.gatewayIds.includes(id)) {
      await agents.update(scope, agent.id, { gatewayIds: [...agent.gatewayIds, id] });
    }
    await setOption(this.options.db, scope.workspaceId, option, id);
    return id;
  }

  private id(scope: Scope): Promise<Id | undefined> {
    return getOption<Id>(this.options.db, scope.workspaceId, option);
  }
}
