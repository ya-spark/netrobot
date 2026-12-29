import { type ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  calls,
  type Core,
  type Interfaces,
  type Plugin,
  type PluginType,
} from '@netrobot/contracts';
import { Peer } from './peer.js';
import { coreHandlers } from './remote-core.js';

const program = fileURLToPath(new URL('./plugin-process.js', import.meta.url));

/** The only parts of the environment a plugin sees. Others can hold keys. */
const passedOn = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'TZ',
];

export function plainEnvironment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        passedOn.includes(entry[0].toUpperCase()) && entry[1] !== undefined,
    ),
  );
}

export interface IsolatedOptions {
  /** Called when it ends by itself, and not because of `stop()`. */
  onCrash?: () => void;
  /** Milliseconds to finish open work before it is ended. */
  stopWithin?: number;
}

export type IsolatedPlugin<T extends PluginType> = Plugin<T> & {
  /** Starts the process and reads the code, so that `migrations` is known before the plugin starts. */
  load(core: Core): Promise<void>;
};

/** Runs a plugin in a process of its own, so a crash or a hang cannot reach the product. */
export function isolated<T extends PluginType>(
  type: T,
  entry: URL,
  { onCrash, stopWithin = 5000 }: IsolatedOptions = {},
): IsolatedPlugin<T> {
  let child: ChildProcess | undefined;
  let peer: Peer | undefined;
  let ended: Promise<void> | undefined;
  let stopping = false;

  /** Ends the process if the call fails, so that nothing half started is left. */
  async function first(name: 'load' | 'start') {
    try {
      return await peer!.call(name);
    } catch (error) {
      stopping = true;
      child!.kill('SIGKILL');
      await ended;
      throw error;
    }
  }

  const plugin: IsolatedPlugin<T> = {
    async load(core) {
      stopping = false;
      const running = fork(program, [entry.href, type, core.pluginId, core.folder], {
        env: plainEnvironment(),
        execArgv: [],
        serialization: 'advanced',
        // What it prints is kept out of the product's own output, and goes to the technical log.
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      child = running;
      running.stdout!.on('data', (data: Buffer) => core.log('info', data.toString().trimEnd()));
      running.stderr!.on('data', (data: Buffer) => core.log('error', data.toString().trimEnd()));
      // Not `close`: Node.js never sends that one when this side disconnects first.
      ended = new Promise<void>((resolve) => {
        running.once('exit', () => resolve());
        running.once('error', () => running.pid === undefined && resolve());
      });
      const connection: Peer = new Peer(
        {
          send: (message) => running.send(message as object, undefined, {}, () => undefined),
          onMessage: (listener) => running.on('message', listener),
          onClose: (listener) => running.once('close', listener),
        },
        coreHandlers(core, () => connection),
      );
      peer = connection;
      running.on('error', () => connection.close());
      const versions = (await first('load')) as number[];
      plugin.migrations = versions.map((to) => ({
        to,
        up: (_store, scope) => connection.call('step', to, 'up', scope) as Promise<void>,
        down: (_store, scope) => connection.call('step', to, 'down', scope) as Promise<void>,
      }));
    },

    async start(core) {
      if (!child || child.exitCode !== null || child.signalCode !== null) await plugin.load(core);
      await first('start');
      const connection = peer!;
      void ended!.then(() => {
        if (!stopping) onCrash?.();
      });
      return Object.fromEntries(
        Object.entries(calls[type]).map(([name, kind]) => [
          name,
          (...args: unknown[]) => connection[kind]('use', name, ...args),
        ]),
      ) as unknown as Interfaces[T];
    },

    async stop() {
      stopping = true;
      const running = child;
      if (!running || running.exitCode !== null || running.signalCode !== null) return;
      const kill = setTimeout(() => running.kill('SIGKILL'), stopWithin);
      try {
        await peer!.call('stop').catch(() => undefined);
        if (running.connected) running.disconnect();
        await ended;
      } finally {
        clearTimeout(kill);
        peer!.close();
      }
    },
  };
  return plugin;
}
