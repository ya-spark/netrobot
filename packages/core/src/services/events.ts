import {
  copyPlain,
  type EventName,
  type Events,
  type Json,
  type Manifest,
  PluginFailure,
  type PluginType,
  type Scope,
  toFailure,
} from '@netrobot/contracts';
import type { Log } from '../data/log.js';
import { limited } from '../supervisor.js';
import type { Scopes } from './scopes.js';

/** What each type can announce. The core announces everything else, so nobody can pretend. */
const announces: Partial<Record<PluginType, readonly EventName[]>> = {
  framework: ['job.started', 'job.step', 'job.finished'],
  memory: ['memory.saved'],
  agents: ['agent.changed', 'skill.changed'],
  safety: ['permission.changed'],
  automation: ['automation.changed'],
};

type Handler = (scope: Scope, data: never) => Promise<void>;

/** Tells plugins and the core what has happened. */
export class EventHub {
  private readonly handlers = new Map<string, Map<EventName, Handler[]>>();

  constructor(
    private readonly scopes: Scopes,
    private readonly log: Log,
    private readonly limit = 30_000,
  ) {}

  on<K extends EventName>(
    listener: string,
    name: K,
    handler: (scope: Scope, data: Events[K]) => Promise<void>,
  ): void {
    const own = this.handlers.get(listener) ?? new Map<EventName, Handler[]>();
    this.handlers.set(listener, own.set(name, [...(own.get(name) ?? []), handler]));
  }

  /** When a plugin stops or starts again, so that it does not hear everything twice. */
  forget(listener: string): void {
    this.handlers.delete(listener);
  }

  /** Does not wait. What a listener does, or fails to do, never reaches the one who tells. */
  emit<K extends EventName>(scope: Scope, name: K, data: Events[K]): void {
    this.scopes.check(scope);
    for (const [listener, own] of this.handlers) {
      for (const handler of own.get(name) ?? []) {
        const copy = copyPlain(data, `The event "${name}"`) as never;
        const work = Promise.resolve().then(() => handler(scope, copy));
        limited(this.limit, `"${name}" in ${listener}`, work).catch((error: unknown) => {
          this.log('error', listener, `Could not handle "${name}"`, {
            problem: toFailure(error).message,
          } as Json);
        });
      }
    }
  }

  emitFrom<K extends EventName>(manifest: Manifest, scope: Scope, name: K, data: Events[K]): void {
    if (!announces[manifest.type]?.includes(name)) {
      throw new PluginFailure('not_allowed', `${manifest.name} may not announce "${name}".`);
    }
    this.emit(scope, name, data);
  }
}
