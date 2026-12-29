import type { Interfaces, Json, PluginType } from '@netrobot/contracts';
import { exampleTools } from '../examples/tools.js';
import { agentsKit, automationKit, gatewaysKit, memoryKit } from './data-kits.js';
import type { FakeCoreOptions } from './fake-core.js';
import { type Check, Kit, type Make } from './kit.js';
import { accountsKit, channelsKit, type ChannelPeer, modelsKit, toolsKit } from './other-kits.js';
import { frameworkCore, frameworkKit } from './framework-kit.js';
import { safetyKit } from './safety-kit.js';

export { fakeCore, type FakeCore, type FakeCoreOptions } from './fake-core.js';
export type { ChannelPeer, Check };

/** What a kit must know about a plugin before it can test it. */
interface Needs {
  accounts: { signIn: { good: Json; bad: Json } };
  /** Called once for each check, after the plugin is made. */
  channels: { peer: () => ChannelPeer };
  tools: { example: { tool: string; input: Json; result: Json } };
}

export type KitOptions<T extends PluginType> = {
  /** Makes a new copy of the plugin. Its data must be only in the core it is given. */
  plugin: Make<T>;
  /** Settings and secrets for the plugin under test. */
  core?: Pick<FakeCoreOptions, 'settings' | 'secrets' | 'folder'>;
} & (T extends keyof Needs ? Needs[T] : unknown);

/**
 * Every check a plugin of this type must pass. For example, with Vitest or `node:test`:
 *
 *     for (const { name, run } of pluginChecks('memory', { plugin: makeMine })) test(name, run);
 */
export function pluginChecks<T extends PluginType>(type: T, options: KitOptions<T>): Check[] {
  const { plugin, core = {} } = options;
  const make = <U extends PluginType>(_type: U, plugins: () => FakeCoreOptions = () => ({})) =>
    new Kit<U>(_type, plugin as unknown as Make<U>, () => ({ ...core, ...plugins() }));
  const needs = options as unknown as Needs[keyof Needs] & Record<string, never>;

  switch (type as PluginType) {
    case 'accounts': {
      const kit = make('accounts');
      accountsKit(kit, (needs as unknown as Needs['accounts']).signIn);
      return kit.checks;
    }
    case 'agents': {
      const kit = make('agents');
      agentsKit(kit);
      return kit.checks;
    }
    case 'framework': {
      const kit = make('framework', frameworkCore);
      frameworkKit(kit);
      return kit.checks;
    }
    case 'models': {
      const kit = make('models');
      modelsKit(kit);
      return kit.checks;
    }
    case 'memory': {
      const kit = make('memory');
      memoryKit(kit);
      return kit.checks;
    }
    case 'gateways': {
      const kit = make('gateways', () => gatewaysCore());
      gatewaysKit(kit, { gatewayId: 'gateway-1', toolPluginId: 'echo' });
      return kit.checks;
    }
    case 'tools': {
      const kit = make('tools');
      toolsKit(kit, (needs as unknown as Needs['tools']).example);
      return kit.checks;
    }
    case 'channels': {
      const kit = make('channels');
      channelsKit(kit, (needs as unknown as Needs['channels']).peer);
      return kit.checks;
    }
    case 'automation': {
      const kit = make('automation');
      automationKit(kit);
      return kit.checks;
    }
    case 'safety': {
      const kit = make('safety');
      safetyKit(kit);
      return kit.checks;
    }
  }
}

/** One agent that is linked to a gateway, one that is not, and one tool. */
function gatewaysCore(): FakeCoreOptions {
  const agents = {
    get: async (_scope: unknown, id: string) => ({
      id,
      name: id,
      role: '',
      instructions: '',
      gatewayIds: id === 'linked' ? ['gateway-1'] : [],
      skillIds: [],
    }),
  } as unknown as Interfaces['agents'];
  return { plugins: { agents, tools: exampleTools() } };
}
