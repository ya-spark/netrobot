import { describe, test } from 'vitest';
import { type Check, pluginChecks } from '../testing/index.js';
import { ExampleChatApp, examples } from './index.js';

let app: ExampleChatApp;

const kits: Record<keyof typeof examples, Check[]> = {
  accounts: pluginChecks('accounts', {
    plugin: () => examples.accounts('open sesame'),
    signIn: { good: { password: 'open sesame' }, bad: { password: 'guess' } },
  }),
  agents: pluginChecks('agents', { plugin: examples.agents }),
  framework: pluginChecks('framework', { plugin: examples.framework }),
  models: pluginChecks('models', { plugin: examples.models }),
  memory: pluginChecks('memory', { plugin: examples.memory }),
  gateways: pluginChecks('gateways', { plugin: examples.gateways }),
  tools: pluginChecks('tools', {
    plugin: examples.tools,
    example: { tool: 'echo', input: { a: 1 }, result: { a: 1 } },
  }),
  channels: pluginChecks('channels', {
    plugin: () => examples.channels((app = new ExampleChatApp())),
    peer: () => {
      const current = app;
      return { write: (text) => current.write(text), sent: () => current.sent };
    },
  }),
  automation: pluginChecks('automation', { plugin: examples.automation }),
  safety: pluginChecks('safety', { plugin: examples.safety }),
};

describe.each(Object.entries(kits))('the example %s plugin', (_type, checks) => {
  test.each(checks)('$name', ({ run }) => run());
});
