import { type Id, PluginFailure, type Scope } from '@netro-runtime/contracts';
import {
  type Database,
  getOption,
  type NetroRuntime,
  type PluginPackage,
  type Plugins,
  setOption,
} from '@netro-runtime/core';
import type { GatewayView } from '@netrobot/api';

const webTools = 'web';
const option = 'defaultGateway';
const renamed = 'gatewayRenamed';
const name = 'External services';
const oldName = 'Netro gateway';

export interface GatewaysOptions {
  db: Database;
  packages: PluginPackage[];
  plugins: () => Plugins;
  connections: () => NetroRuntime['connections'];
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
   * Adds the gateway of someone else, such as n8n, and gives it to these agents. It gets a gateway
   * of its own here, so that an agent can have it, our own, or both.
   */
  async addOther(
    scope: Scope,
    other: { otherGateway: string; name: string; url: string; agentIds: Id[] },
  ): Promise<{ id: Id; serverId: string }> {
    const { agentIds, ...server } = other;
    const serverId = await this.options.connections().add(scope, server);
    try {
      const gateways = await this.options.plugins().use('gateways');
      const { id } = await gateways.save(scope, {
        name: server.name,
        tools: [{ pluginId: serverId }],
      });
      const agents = await this.options.plugins().use('agents');
      for (const agent of await agents.list(scope)) {
        if (!agentIds.includes(agent.id)) continue;
        await agents.update(scope, agent.id, { gatewayIds: [...agent.gatewayIds, id] });
      }
      return { id, serverId };
    } catch (error) {
      await this.removeServer(scope, serverId);
      throw error;
    }
  }

  /** Removes a server the owner added. The gateway that was made for it goes too. */
  async removeServer(scope: Scope, serverId: string): Promise<void> {
    const connections = this.options.connections();
    const all = await this.list(scope);
    const isOther = this.options.packages.some(
      ({ manifest }) => manifest.id === serverId && manifest.otherGateway !== undefined,
    );
    await connections.remove(scope, serverId);
    if (!isOther) return;
    const gateways = await this.options.plugins().use('gateways');
    for (const { id, tools, isDefault } of all) {
      const isOnlyFor = tools.length > 0 && tools.every(({ pluginId }) => pluginId === serverId);
      if (isOnlyFor && !isDefault) await gateways.delete(scope, id);
    }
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

  /** Gives a default gateway from before it was called this the new name, once. */
  async rename(scope: Scope): Promise<void> {
    const { db, plugins } = this.options;
    if (await getOption(db, scope.workspaceId, renamed)) return;
    const id = await this.id(scope);
    if (id === undefined) return;
    const gateways = await plugins().use('gateways');
    const gateway = (await gateways.list(scope)).find((one) => one.id === id);
    // Any other name is the user's own choice.
    if (gateway?.name === oldName) await gateways.save(scope, { ...gateway, name });
    // The starter skill for news tells the user which gateway to give an agent.
    const agents = await plugins().use('agents');
    for (const skill of await agents.skills(scope)) {
      const text = skill.text.replaceAll(`the "${oldName}"`, `the "${name}" gateway`);
      if (text !== skill.text) await agents.saveSkill(scope, { ...skill, text });
    }
    await setOption(db, scope.workspaceId, renamed, true);
  }

  private id(scope: Scope): Promise<Id | undefined> {
    return getOption<Id>(this.options.db, scope.workspaceId, option);
  }
}
