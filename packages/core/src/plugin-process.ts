/** Runs one plugin. The main process starts this file, and talks to it through `process.send`. */
import { calls, crossing, missingCalls, type Plugin, type PluginType } from '@netrobot/contracts';
import { Peer } from './peer.js';
import { remoteCore } from './remote-core.js';

const [entry, type, pluginId, folder] = process.argv.slice(2) as [
  string,
  PluginType,
  string,
  string,
];

const { core, handlers } = remoteCore(() => peer, { pluginId, folder });
let plugin: Plugin | undefined;

const peer: Peer = new Peer(
  {
    send: (message) => process.send!(message, undefined, {}, () => undefined),
    onMessage: (listener) => process.on('message', listener),
    onClose: (listener) => process.on('disconnect', listener),
  },
  {
    ...handlers,
    async start() {
      const loaded = (await import(entry)) as { default?: Plugin };
      if (typeof loaded.default?.start !== 'function') {
        throw new Error('The entry file must have a plugin as its default export.');
      }
      plugin = loaded.default;
      const provided = await plugin.start(core);
      const missing = missingCalls(type, provided);
      if (missing.length > 0) throw new Error(`The plugin does not have: ${missing.join(', ')}`);
      const safe = crossing(type, provided) as unknown as Record<string, () => unknown>;
      for (const name of Object.keys(calls[type])) serve[name] = safe[name]!;
    },
    use: (name: string, ...args: never[]) => serve[name]!(...args),
    stop: async () => plugin?.stop(),
  },
);
const serve: Record<string, (...args: never[]) => unknown> = {};

// Never outlive NetroBot.
process.on('disconnect', () => process.exit());
// Pressing Ctrl+C reaches every process. The main one decides when this one stops.
process.on('SIGINT', () => undefined);
