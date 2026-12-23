import { calls, PluginFailure, type PluginType } from '@netrobot/contracts';
import type { Supervisor } from './supervisor.js';

type AnyCalls = Record<string, (...args: unknown[]) => unknown>;

/**
 * One job that a plugin does, such as being the memory. Others hold on to the slot and not to the
 * plugin, so they notice nothing when it is replaced, except perhaps a short wait.
 */
export class Slot {
  current: Supervisor | undefined;
  private running = 0;
  private closed: Promise<void> | undefined;
  private readonly whenIdle: (() => void)[] = [];

  calls(type: PluginType): AnyCalls {
    const through: AnyCalls = {};
    for (const [name, kind] of Object.entries(calls[type])) {
      if (kind === 'stream') {
        const open = () => this.open();
        through[name] = async function* (...args) {
          const plugin = await open();
          yield* plugin[name]!(...args) as AsyncIterable<unknown>;
        };
      } else {
        through[name] = async (...args) => {
          // Counted at once, so that nobody can think it idle before the call begins.
          const plugin = await this.open(() => this.running++);
          try {
            return await plugin[name]!(...args);
          } finally {
            this.running--;
            if (this.running === 0) this.whenIdle.splice(0).forEach((done) => done());
          }
        };
      }
    }
    return through;
  }

  /** New calls wait until what it gives back is called. */
  close(): () => void {
    if (this.closed) throw new PluginFailure('unavailable', 'This is being replaced already.');
    const { promise, resolve } = Promise.withResolvers<void>();
    this.closed = promise;
    return () => {
      this.closed = undefined;
      resolve();
    };
  }

  /** Streams are not waited for, because some never end. */
  async idle(): Promise<void> {
    if (this.running === 0) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.whenIdle.push(resolve);
    await promise;
  }

  private async open(count?: () => void): Promise<AnyCalls> {
    while (this.closed) await this.closed;
    if (!this.current) throw new PluginFailure('unavailable', 'This plugin is off.');
    count?.();
    return this.current.calls as unknown as AnyCalls;
  }
}
