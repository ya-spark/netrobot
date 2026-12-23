import { expect, test } from 'vitest';
import {
  copyPlain,
  crossing,
  eventNames,
  type Memory,
  type MemoryItem,
  PluginFailure,
  type Scope,
} from './index.js';

const scope: Scope = { token: 't', workspaceId: 'w' };

test('copies plain data, and leaves out undefined fields', () => {
  const value = { a: [1, 'two', null, { b: true }], c: undefined };
  const copy = copyPlain(value);
  expect(copy).toEqual({ a: [1, 'two', null, { b: true }] });
  expect(copy).not.toHaveProperty('c');
  expect((copy as unknown as typeof value).a).not.toBe(value.a);
});

const loop: { self?: unknown } = {};
loop.self = loop;
test.each([
  [{ at: new Date(0) }, 'value.at is a Date'],
  [[1, undefined], 'value[1] is undefined'],
  [[() => 1], 'value[0] is a function'],
  [{ n: Number.NaN }, 'value.n is NaN'],
  [new Map(), 'value is a Map'],
  [10n, 'value is a bigint'],
  [loop, 'value.self is something that contains itself'],
  [JSON.parse('{"__proto__": 1}'), 'value is a field called "__proto__"'],
])('refuses %o', (value, message) => {
  expect(() => copyPlain(value)).toThrow(message);
});

test('the same value twice is not a loop', () => {
  const same = { a: 1 };
  expect(copyPlain([same, same])).toEqual([same, same]);
});

test('neither side can change what the other holds', async () => {
  const held = { items: [{ id: '1', text: 'one' } as MemoryItem] };
  const memory = crossing('memory', { list: async () => held } as unknown as Memory);
  const page = await memory.list(scope, {});
  page.items[0]!.text = 'changed';
  expect(held.items[0]!.text).toBe('one');
});

test('hides an unexpected error, and keeps a deliberate one', async () => {
  const memory = crossing('memory', {
    list: async () => {
      throw new Error('password is hunter2');
    },
    update: async () => {
      throw new PluginFailure('not_found', 'No such memory.');
    },
    async *export() {
      yield { id: '1' };
      throw new Error('password is hunter2');
    },
  } as unknown as Memory);
  await expect(memory.list(scope, {})).rejects.toMatchObject({
    code: 'failed',
    message: 'This plugin had a problem.',
  });
  await expect(memory.update(scope, '1', '')).rejects.toMatchObject({
    code: 'not_found',
    message: 'No such memory.',
  });
  await expect(Array.fromAsync(memory.export(scope))).rejects.toMatchObject({
    message: 'This plugin had a problem.',
  });
});

test('ends a stream at the source when the reader stops', async () => {
  let ended = false;
  const memory = crossing('memory', {
    async *export() {
      try {
        while (true) yield { id: '1' };
      } finally {
        ended = true;
      }
    },
  } as unknown as Memory);
  for await (const _ of memory.export(scope)) break;
  expect(ended).toBe(true);
});

test('every event name is listed once', () => {
  expect(new Set(eventNames).size).toBe(eventNames.length);
});
