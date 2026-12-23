import {
  type Base,
  calls,
  type Core,
  crossing,
  type Interfaces,
  missingCalls,
  type Plugin,
  PluginFailure,
  type PluginState,
  type PluginType,
  toFailure,
} from '@netrobot/contracts';
import type { IsolatedPlugin } from './isolated.js';

export interface Limits {
  /** Milliseconds for a plugin to start, and to stop. */
  start: number;
  stop: number;
  /** Milliseconds for one call. */
  call: number;
  /** Some calls do real work, and are given longer. */
  slowCall: number;
  /** Milliseconds for a plugin that was too slow to show that it is still alive. */
  health: number;
  /** A plugin that crashes more often than this in `crashWindow` is turned off. */
  crashes: number;
  crashWindow: number;
  /** Milliseconds to wait before each restart in a row. */
  restartDelays: readonly number[];
}

export const defaultLimits: Limits = {
  start: 30_000,
  stop: 10_000,
  call: 30_000,
  slowCall: 10 * 60_000,
  health: 5_000,
  crashes: 3,
  crashWindow: 10 * 60_000,
  restartDelays: [0, 1_000, 5_000],
};

/** These use tools or the internet, or move everything a plugin holds. */
const slow = new Set(['tools.call', 'gateways.call', 'channels.send', 'channels.file']);
const isSlow = (type: PluginType, name: string) => name === 'import' || slow.has(`${type}.${name}`);

export async function limited<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new PluginFailure('timeout', `${what} took too long.`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Keeps one copy of a plugin running, and stands between it and everything that calls it. */
export class Supervisor<T extends PluginType = PluginType> {
  state: PluginState = 'installed';
  /** Why it is off, in plain words. */
  problem?: string;
  /** Safe to hold on to. It always reaches the copy that is running now. */
  readonly calls: Interfaces[T];

  private plugin: Plugin<T> | undefined;
  private provided: Interfaces[T] | undefined;
  private crashes: number[] = [];
  private restart: NodeJS.Timeout | undefined;
  private starting: Promise<void> | undefined;
  /** Goes up on every start and stop, so that old news can be told apart. */
  private round = 0;

  constructor(
    private readonly options: {
      type: T;
      name: string;
      /** Makes a new copy. A copy in the main process cannot crash alone, so it never calls back. */
      make: (onCrash: () => void) => Plugin<T> | Promise<Plugin<T>>;
      /** Brings the plugin's saved data up to date, before it starts. */
      prepare?: (plugin: Plugin<T>) => Promise<void>;
      core: Core;
      limits: Limits;
      /** Whether ending this copy can free a hung call. */
      canEnd: boolean;
      onState?: (state: PluginState, problem?: string) => void;
    },
  ) {
    this.calls = this.guard();
  }

  /** Starts it, or gives the start that is already under way. Never throws: see `state`. */
  start(): Promise<void> {
    this.starting ??= this.begin().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async begin() {
    if (this.state === 'active') return;
    const round = ++this.round;
    const { type, name, make, prepare, core, limits } = this.options;
    this.set('starting');
    let plugin: Plugin<T> | undefined;
    try {
      const load = async () => {
        plugin = await make(() => this.crashed(round));
        if (round !== this.round) throw new PluginFailure('unavailable', `${name} is off.`);
        this.plugin = plugin;
        if ('load' in plugin) await (plugin as IsolatedPlugin<T>).load(core);
        return plugin;
      };
      const work = async (plugin: Plugin<T>) => {
        const provided = await plugin.start(core);
        const missing = missingCalls(type, provided);
        if (missing.length > 0) {
          throw new PluginFailure('invalid', `${name} does not have: ${missing.join(', ')}.`);
        }
        const safe = crossing(type, provided);
        const { ok, message } = await (safe as Base).health();
        if (!ok) throw new PluginFailure('unavailable', message ?? `${name} is not healthy.`);
        return safe;
      };
      const loaded = await limited(limits.start, `Starting ${name}`, load());
      if (prepare) await limited(limits.slowCall, `Updating the data of ${name}`, prepare(loaded));
      const provided = await limited(limits.start, `Starting ${name}`, work(loaded));
      if (round !== this.round) return void this.end(plugin);
      this.provided = provided;
      this.set('active');
    } catch (error) {
      void this.end(plugin);
      if (round !== this.round) return;
      this.plugin = undefined;
      core.log('error', `${name} did not start`, { reason: String(toReason(error)) });
      this.set('failed', toFailure(error).message);
    }
  }

  async stop(): Promise<void> {
    this.round++;
    clearTimeout(this.restart);
    const { plugin } = this;
    this.plugin = this.provided = undefined;
    if (this.state === 'installed' || this.state === 'off') return;
    this.set('stopping');
    await this.end(plugin);
    this.set('off');
  }

  private async end(plugin: Plugin<T> | undefined) {
    const { limits, name } = this.options;
    await limited(limits.stop, `Stopping ${name}`, Promise.resolve(plugin?.stop())).catch(
      () => undefined,
    );
  }

  private crashed(round: number) {
    if (round !== this.round || this.state !== 'active') return;
    const { name, core, limits } = this.options;
    this.plugin = this.provided = undefined;
    const now = Date.now();
    this.crashes = [...this.crashes.filter((at) => at > now - limits.crashWindow), now];
    core.log('error', `${name} crashed`, { times: this.crashes.length });
    if (this.crashes.length > limits.crashes) {
      this.set('failed', `${name} was turned off, because it kept crashing.`);
      return;
    }
    this.set('starting');
    const delays = limits.restartDelays;
    const delay = delays[Math.min(this.crashes.length, delays.length) - 1] ?? 0;
    this.restart = setTimeout(() => void this.start(), delay);
  }

  private set(state: PluginState, problem?: string) {
    this.state = state;
    if (problem === undefined) delete this.problem;
    else this.problem = problem;
    this.options.onState?.(state, problem);
  }

  private running(): Interfaces[T] {
    if (this.provided) return this.provided;
    const { name } = this.options;
    throw new PluginFailure(
      'unavailable',
      this.problem ?? (this.state === 'starting' ? `${name} is starting.` : `${name} is off.`),
    );
  }

  private guard(): Interfaces[T] {
    const { type, name, limits } = this.options;
    type AnyCalls = Record<string, (...args: unknown[]) => unknown>;
    const guarded: AnyCalls = {};
    for (const [call, kind] of Object.entries(calls[type])) {
      const reach = (args: unknown[]) => (this.running() as unknown as AnyCalls)[call]!(...args);
      if (kind === 'stream') {
        guarded[call] = async function* (...args) {
          yield* reach(args) as AsyncIterable<unknown>;
        };
      } else {
        const ms = isSlow(type, call) ? limits.slowCall : limits.call;
        guarded[call] = async (...args) => {
          const { round } = this;
          try {
            return await limited(ms, name, reach(args) as Promise<unknown>);
          } catch (error) {
            const failure = toFailure(error);
            if (failure.code === 'timeout') void this.checkAlive(round);
            throw failure;
          }
        };
      }
    }
    return guarded as unknown as Interfaces[T];
  }

  /** After a call took too long: a slow plugin is left alone, and a hung one is restarted. */
  private async checkAlive(round: number) {
    const { provided, plugin } = this;
    const { limits, name, canEnd } = this.options;
    if (!provided || !canEnd || round !== this.round) return;
    try {
      await limited(limits.health, name, (provided as Base).health());
    } catch {
      if (round !== this.round || provided !== this.provided) return;
      this.crashed(round);
      await this.end(plugin);
    }
  }
}

/** For the technical log only, where details help. */
function toReason(error: unknown): unknown {
  return error instanceof Error && error.cause !== undefined ? error.cause : error;
}
