import {
  crossing,
  type Interfaces,
  isPluginError,
  missingCalls,
  type Plugin,
  type PluginError,
  type PluginType,
} from '@netrobot/contracts';
import { fakeCore, type FakeCore, type FakeCoreOptions } from './fake-core.js';

/** One thing a plugin must do. Hand `run` to any test runner: it throws when the plugin fails. */
export interface Check {
  name: string;
  run(): Promise<void>;
}

/** A plugin started with a fake core, behind the same boundary as in the product. */
export interface Started<T extends PluginType> {
  core: FakeCore;
  plugin: Interfaces[T];
  /** Stops this copy, and starts a new one with the same data. */
  restart(): Promise<Interfaces[T]>;
}

export type Make<T extends PluginType> = () => Plugin<T>;

/** What each type's own checks build on. */
export class Kit<T extends PluginType> {
  readonly checks: Check[] = [];

  constructor(
    readonly type: T,
    readonly make: Make<T>,
    readonly coreOptions: () => FakeCoreOptions,
  ) {
    this.check('has every call this type must have', async () => {
      const running = make();
      const provided = await running.start(fakeCore(coreOptions()));
      try {
        const missing = missingCalls(type, provided);
        assert(missing.length === 0, `It does not have: ${missing.join(', ')}`);
      } finally {
        await running.stop();
      }
    });
    this.with('reports its health and features', async ({ plugin }) => {
      const { ok, message } = await plugin.health();
      assert(ok === true, `It says it is not healthy: ${message ?? 'no reason given'}`);
      const features = await plugin.features();
      assert(
        Array.isArray(features) && features.every((name) => typeof name === 'string'),
        'features() must give a list of names',
      );
    });
  }

  check(name: string, run: () => Promise<void>) {
    this.checks.push({ name, run: () => within(10_000, run()) });
  }

  /** A check with a fresh plugin, which is stopped afterwards. */
  with(name: string, run: (started: Started<T>) => Promise<void>) {
    this.check(name, () => this.start(run));
  }

  async start(run: (started: Started<T>) => Promise<void>) {
    const core = fakeCore(this.coreOptions());
    let running: Plugin<T>;
    const begin = async () => {
      running = this.make();
      return crossing(this.type, await running.start(core));
    };
    const plugin = await begin();
    try {
      await run({
        core,
        plugin,
        restart: async () => {
          await running.stop();
          return begin();
        },
      });
    } finally {
      await running!.stop();
    }
  }
}

export function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Equal as plain data. The order of fields does not matter. */
export function same(actual: unknown, expected: unknown, what: string) {
  const [a, b] = [sorted(actual), sorted(expected)];
  assert(a === b, `${what}: expected ${b}, but got ${a}`);
}

function sorted(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'object' && item !== null && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
        : item,
    ) ?? 'nothing'
  );
}

/** Runs something that must fail, and gives back its error. */
export async function fails(run: Promise<unknown>, what: string): Promise<PluginError> {
  try {
    await run;
  } catch (error) {
    if (isPluginError(error)) return error;
    throw error;
  }
  throw new Error(`${what} should be refused`);
}

export async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const item of items) found.push(item);
  return found;
}

export async function* stream<T>(items: T[]): AsyncGenerator<T> {
  yield* items;
}

export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Took longer than ${ms / 1000} seconds`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
