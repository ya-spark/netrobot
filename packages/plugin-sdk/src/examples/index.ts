/** The smallest plugin of each type that follows every rule. They need no AI and no internet. */
import { definePlugin, type Plugin } from '../index.js';
import { exampleAccounts } from './accounts.js';
import { exampleAgents } from './agents.js';
import { exampleAutomation } from './automation.js';
import { exampleChannel, ExampleChatApp } from './channels.js';
import { exampleGateways } from './gateways.js';
import { exampleMemory } from './memory.js';
import { exampleModels } from './models.js';
import { exampleFramework } from './framework.js';
import { exampleSafety } from './safety.js';
import { exampleTools } from './tools.js';

export { ExampleChatApp };

const stop = () => Promise.resolve();

export const examples = {
  accounts: (password: string): Plugin<'accounts'> =>
    definePlugin('accounts', { start: (core) => exampleAccounts(core, password), stop }),
  agents: () => definePlugin('agents', { start: exampleAgents, stop }),
  framework: () => definePlugin('framework', { start: exampleFramework, stop }),
  models: () => definePlugin('models', { start: async () => exampleModels(), stop }),
  memory: () => definePlugin('memory', { start: exampleMemory, stop }),
  gateways: () => definePlugin('gateways', { start: exampleGateways, stop }),
  tools: () => definePlugin('tools', { start: async () => exampleTools(), stop }),
  channels: (app = new ExampleChatApp()) =>
    definePlugin('channels', { start: (core) => exampleChannel(core, app), stop }),
  automation: () => definePlugin('automation', { start: exampleAutomation, stop }),
  safety: () => definePlugin('safety', { start: exampleSafety, stop }),
};
