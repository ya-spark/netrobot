import { fakeCore, pluginChecks } from '@netrobot/plugin-sdk/testing';
import { expect, test } from 'vitest';
import { examples } from '@netrobot/plugin-sdk/examples';
import builtin from './index.js';

for (const { name, run } of pluginChecks('memory', { plugin: () => builtin })) test(name, run);

test('brings back what fits first, and the rest while there is room', async () => {
  const core = fakeCore();
  const memory = await builtin.start(core);
  const scope = core.scope({ userId: 'owner' });
  const item = { layer: 'user', ownerId: 'owner', sensitive: false } as const;
  const source = { type: 'chat', id: 'a/b' };
  await memory.save(scope, { ...item, source, text: 'Likes green tea' });
  await memory.save(scope, { ...item, source, text: 'Lives in Sydney' });
  const found = await memory.recall(scope, 'What is the weather in Sydney?', 5);
  expect(found.map(({ text }) => text)).toEqual(['Lives in Sydney', 'Likes green tea']);
});

test('memories moved to the other plugin keep their text, source and corrections', async () => {
  const from = fakeCore();
  const to = fakeCore();
  const one = await builtin.start(from);
  // The simple plugin is the SDK's one, and plugins cannot import each other.
  const other = await examples.memory().start(to);
  const scope = from.scope({ userId: 'owner' });
  const item = { layer: 'user', ownerId: 'owner', sensitive: false } as const;
  const source = { type: 'chat', id: 'a/b' };
  const wrong = await one.save(scope, { ...item, source, text: 'The meeting is on Monday' });
  await one.save(scope, { ...item, source, text: 'It is on Tuesday', corrects: wrong.id });
  const items = await Array.fromAsync(one.export(scope));
  async function* all() {
    yield* items;
  }
  const there = to.scope({ userId: 'owner' });
  expect(await other.import(there, all())).toEqual({ moved: 2, left: [] });
  expect(await Array.fromAsync(other.export(there))).toEqual(items);
});
