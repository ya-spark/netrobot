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

/** Runs a plugin in a process of its own, so a crash or a hang cannot reach NetroBot. */
export function isolated<T extends PluginType>(
  type: T,
  entry: URL,
  { onCrash, stopWithin = 5000 }: IsolatedOptions = {},
): Plugin<T> {
  let child: ChildProcess | undefined;
  let peer: Peer | undefined;
  let ended: Promise<void> | undefined;
  let stopping = false;

  return {
    async start(core: Core) {
      stopping = false;
      const running = fork(program, [entry.href, type, core.pluginId, core.folder], {
        env: plainEnvironment(),
        execArgv: [],
        serialization: 'advanced',
        // What it prints is kept out of NetroBot's own output, and goes to the technical log.
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      child = running;
      running.stdout!.on('data', (data: Buffer) => core.log('info', data.toString().trimEnd()));
      running.stderr!.on('data', (data: Buffer) => core.log('error', data.toString().trimEnd()));
      // Not `close`: Node.js never sends that one when this side disconnects first.
      const ending = new Promise<void>((resolve) => {
        running.once('exit', () => resolve());
        running.once('error', () => running.pid === undefined && resolve());
      });
      ended = ending;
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
      try {
        await connection.call('start');
      } catch (error) {
        stopping = true;
        running.kill('SIGKILL');
        await ending;
        throw error;
      }
      void ending.then(() => {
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
}
