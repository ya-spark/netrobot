import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolated, mcpTools } from '@netrobot/core/runtime';
import type { Plugin, PluginType } from '@netrobot/plugin-sdk';
import { type Check, pluginChecks } from '@netrobot/plugin-sdk/testing';
import { afterAll, describe, test } from 'vitest';

const entry = (type: PluginType) =>
  new URL(`../test-plugins/good/${type}/example-${type}/index.js`, import.meta.url);

type Place = <T extends PluginType>(type: T) => () => Plugin<T>;

/** The plugin's own code is the same in both. Only where it runs is different. */
const inMain = await Promise.all(
  (['accounts', 'agents', 'framework', 'models', 'memory', 'gateways', 'channels'] as PluginType[])
    .concat('automation', 'safety')
    .map(async (type) => [type, (await import(entry(type).href)).default as Plugin] as const),
);
const places: Record<string, Place> = {
  'the main process': (type) => () =>
    inMain.find(([name]) => name === type)![1] as unknown as Plugin<typeof type>,
  'its own process': (type) => () => isolated(type, entry(type)),
};

const folders: string[] = [];
afterAll(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function kits(place: Place): Partial<Record<PluginType, Check[]>> {
  const chatFile = (name: string) => join(folders.at(-1)!, name);
  return {
    accounts: pluginChecks('accounts', {
      plugin: place('accounts'),
      signIn: { good: { password: 'open sesame' }, bad: { password: 'guess' } },
    }),
    agents: pluginChecks('agents', { plugin: place('agents') }),
    framework: pluginChecks('framework', { plugin: place('framework') }),
    models: pluginChecks('models', { plugin: place('models') }),
    memory: pluginChecks('memory', { plugin: place('memory') }),
    gateways: pluginChecks('gateways', { plugin: place('gateways') }),
    channels: pluginChecks('channels', {
      plugin: place('channels'),
      core: {
        get folder() {
          folders.push(mkdtempSync(join(tmpdir(), 'netrobot-')));
          return folders.at(-1)!;
        },
      },
      peer: () => ({
        write: (text) => appendFileSync(chatFile('in'), `${text}\n`),
        sent: () => readFileSync(chatFile('out'), 'utf8').split('\n').slice(0, -1),
      }),
    }),
    automation: pluginChecks('automation', { plugin: place('automation') }),
    safety: pluginChecks('safety', { plugin: place('safety') }),
  };
}

describe.each(Object.entries(places))('in %s', (_place, place) => {
  describe.each(Object.entries(kits(place)))('a plugin of type %s', (_type, checks) => {
    test.each(checks)('$name', ({ run }) => run());
  });
});

describe('an MCP server', () => {
  const folder = fileURLToPath(
    new URL('../test-plugins/good/tools/example-tools/', import.meta.url),
  );
  const checks = pluginChecks('tools', {
    plugin: () => mcpTools({ command: process.execPath, args: ['server.mjs'] }, { folder }),
    example: { tool: 'echo', input: { text: 'hello' }, result: 'hello' },
  });
  test.each(checks)('$name', ({ run }) => run());
});
