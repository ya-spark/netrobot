import type { Json } from './basics.js';
import { calls } from './calls.js';
import { PluginFailure, toFailure } from './errors.js';
import type { PluginType } from './manifest.js';
import type { Interfaces } from './plugin.js';

/**
 * Copies plain data, so that neither side can change what the other holds. Throws if the value
 * could not be sent between processes. Fields set to undefined are left out, as in JSON.
 */
export function copyPlain(value: unknown, where = 'value'): Json | undefined {
  return copy(value, where, []);
}

function copy(value: unknown, where: string, inside: object[]): Json | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object') throw notPlain(where, describe(value));
  if (inside.includes(value)) throw notPlain(where, 'something that contains itself');
  const path = [...inside, value];

  if (Array.isArray(value)) {
    return Array.from(value, (item: unknown, i) => {
      if (item === undefined) throw notPlain(`${where}[${i}]`, 'undefined');
      return copy(item, `${where}[${i}]`, path) as Json;
    });
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) {
    throw notPlain(where, describe(value));
  }
  const result: { [key: string]: Json } = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === '__proto__') throw notPlain(where, 'a field called "__proto__"');
    const copied = copy(item, `${where}.${key}`, path);
    if (copied !== undefined) result[key] = copied;
  }
  return result;
}

function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') return `a ${value?.constructor?.name ?? 'special object'}`;
  return `a ${typeof value}`;
}

function notPlain(where: string, what: string) {
  return new PluginFailure(
    'invalid',
    `${where} is ${what}, which cannot be sent between processes.`,
  );
}

function isStream(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

async function* copyStream(items: AsyncIterable<unknown>, where: string) {
  try {
    for await (const item of items) yield copyPlain(item, where);
  } catch (error) {
    throw toFailure(error);
  }
}

type AnyCall = (...args: unknown[]) => unknown;

/**
 * Puts the same boundary around a plugin whether it runs in this process or in another: data is
 * copied both ways, and errors have one shape.
 */
export function crossing<T extends PluginType>(type: T, plugin: Interfaces[T]): Interfaces[T] {
  const target = plugin as unknown as Record<string, AnyCall>;
  const wrapped: Record<string, AnyCall> = {};
  for (const [name, kind] of Object.entries(calls[type])) {
    const label = `${type}.${name}`;
    const send = (args: unknown[]) => {
      const copied = args.map((arg, i) =>
        isStream(arg)
          ? copyStream(arg, `${label} input ${i + 1}`)
          : copyPlain(arg, `${label} input ${i + 1}`),
      );
      return target[name]!(...copied);
    };
    wrapped[name] =
      kind === 'stream'
        ? async function* (...args) {
            try {
              yield* copyStream(send(args) as AsyncIterable<unknown>, `${label} output`);
            } catch (error) {
              throw toFailure(error);
            }
          }
        : async (...args) => {
            try {
              return copyPlain(await send(args), `${label} output`);
            } catch (error) {
              throw toFailure(error);
            }
          };
  }
  return wrapped as unknown as Interfaces[T];
}
