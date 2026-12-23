import {
  type Core,
  definePlugin,
  type Gateway,
  type Gateways,
  healthy,
  type Id,
  type Json,
  PluginFailure,
  type Scope,
  type ToolInfo,
  toFailure,
} from '@netrobot/plugin-sdk';

const collection = 'gateways';

interface Linked {
  info: ToolInfo;
  pluginId: string;
  tool: string;
  signInId?: Id;
}

/** Models handle short names far better than long ones with ids in them. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);

function gateways(core: Core): Gateways {
  async function* each(scope: Scope): AsyncGenerator<Gateway> {
    let after: string | undefined;
    do {
      const page = await core.store.find(scope, collection, after === undefined ? {} : { after });
      for (const { value } of page.items) yield value as unknown as Gateway;
      after = page.next;
    } while (after !== undefined);
  }
  const put = async (scope: Scope, gateway: Gateway) => {
    await core.store.put(scope, collection, gateway.id, gateway as unknown as Json);
    return gateway;
  };
  const all = async (scope: Scope) =>
    (await Array.fromAsync(each(scope))).sort((a, b) => a.name.localeCompare(b.name));

  /** The tools behind this agent's own gateways, each under a short name that is its alone. */
  async function linked(scope: Scope): Promise<Linked[]> {
    if (scope.agentId === undefined) return [];
    const agent = await (await core.use('agents')).get(scope, scope.agentId);
    const found: Linked[] = [];
    const taken = new Set<string>();
    for (const gateway of await all(scope)) {
      if (!agent?.gatewayIds.includes(gateway.id)) continue;
      for (const { pluginId, signInId } of gateway.tools) {
        let listed: ToolInfo[];
        try {
          listed = await (await core.use('tools', pluginId, signInId)).list();
        } catch (error) {
          // One server that does not work must not take the others with it.
          core.log('warn', `Could not list the tools of ${pluginId}`, {
            problem: toFailure(error).message,
          });
          continue;
        }
        for (const info of listed) {
          let name = plain(info.name) || 'tool';
          if (taken.has(name)) name = `${plain(gateway.name)}_${name}`;
          for (let n = 2; taken.has(name); n++) name = `${plain(info.name)}_${n}`;
          taken.add(name);
          found.push({
            info: { ...info, name },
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
    list: all,
    save: (scope, gateway) => put(scope, { ...gateway, id: gateway.id ?? crypto.randomUUID() }),
    delete: (scope, id) => core.store.delete(scope, collection, id),
    async toolsFor(scope) {
      const tools = await linked(scope);
      const safety = await core.use('safety').catch(() => undefined);
      const shown: ToolInfo[] = [];
      for (const { info, pluginId, tool, signInId } of tools) {
        const answer = await safety?.preview(scope, {
          name: `${pluginId}.${tool}`,
          effect: info.effect ?? 'run',
          targets: signInId === undefined ? {} : { account: [signInId] },
        });
        if (answer !== 'deny') shown.push(info);
      }
      return shown;
    },
    async call(scope, call) {
      const found = (await linked(scope)).find(({ info }) => info.name === call.tool);
      if (!found) throw new PluginFailure('not_allowed', 'This agent cannot use that tool.');
      const tools = await core.use('tools', found.pluginId, found.signInId);
      return tools.call(scope, { ...call, tool: found.tool });
    },
    export: each,
    async import(scope, items) {
      let moved = 0;
      for await (const item of items) {
        await put(scope, item);
        moved++;
      }
      return { moved, left: [] };
    },
  };
}

export default definePlugin('gateways', {
  start: async (core) => gateways(core),
  async stop() {},
});
