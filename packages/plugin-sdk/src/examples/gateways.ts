import type { Core, Gateway, Gateways, Scope, ToolInfo } from '../index.js';
import { healthy, PluginFailure } from '../index.js';
import { records } from './records.js';

export async function exampleGateways(core: Core): Promise<Gateways> {
  const gateways = records<Gateway>(core.store, 'gateways');

  async function linked(scope: Scope) {
    if (scope.agentId === undefined) return [];
    const agent = await (await core.use('agents')).get(scope, scope.agentId);
    const all = await gateways.all(scope);
    const found: { info: ToolInfo; pluginId: string; tool: string; signInId?: string }[] = [];
    for (const gateway of all.filter(({ id }) => agent?.gatewayIds.includes(id))) {
      for (const { pluginId, signInId } of gateway.tools) {
        const tools = await core.use('tools', pluginId, signInId);
        for (const info of await tools.list()) {
          found.push({
            info: { ...info, name: `${gateway.id}.${pluginId}.${info.name}` },
            pluginId,
            tool: info.name,
            ...(signInId !== undefined && { signInId }),
          });
        }
      }
    }
    return found;
  }

  return {
    ...healthy,
    list: gateways.all,
    save: gateways.save,
    delete: gateways.delete,
    toolsFor: async (scope) => (await linked(scope)).map(({ info }) => info),
    async call(scope, call) {
      const found = (await linked(scope)).find(({ info }) => info.name === call.tool);
      if (!found) throw new PluginFailure('not_allowed', 'This agent cannot use that tool.');
      const tools = await core.use('tools', found.pluginId, found.signInId);
      return tools.call(scope, { ...call, tool: found.tool });
    },
    export: gateways.each,
    import: gateways.import,
  };
}
