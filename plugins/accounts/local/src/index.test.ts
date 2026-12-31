import { fakeCore, pluginChecks } from '@netro-runtime/plugin-sdk/testing';
import { expect, test } from 'vitest';
import { localAccounts } from './index.js';

for (const { name, run } of pluginChecks('accounts', {
  plugin: () => localAccounts(),
  signIn: { good: { username: 'netro', password: 'netro' }, bad: { password: 'wrong' } },
})) {
  test(name, run);
}

async function start() {
  const core = fakeCore();
  let time = 0;
  const plugin = await localAccounts(() => time).start(core);
  const scope = core.scope();
  const sign = (password: string) => plugin.signIn(scope, { password });
  return { plugin, scope, sign, pass: (seconds: number) => (time += seconds * 1000) };
}

test('the standard password works until the owner chooses another', async () => {
  const { plugin, scope, sign } = await start();
  const hint = async () => (await plugin.signInForm(scope)) as { description?: string };
  expect(await sign('netro')).toEqual({ user: expect.objectContaining({ id: 'owner' }) });
  expect((await hint()).description).toContain('"netro"');
  expect(await plugin.signIn(scope, { username: 'sam', password: 'netro' })).toMatchObject({
    refused: expect.any(String),
  });
  await expect(plugin.setPassword(scope, 'owner', 'short')).rejects.toThrow('at least 8');
  await plugin.setPassword(scope, 'owner', 'my own password');
  expect(await sign('netro')).toMatchObject({ refused: expect.any(String) });
  expect(await sign('my own password')).toMatchObject({ user: { id: 'owner' } });
  expect(await hint()).not.toHaveProperty('description');
});

test('wrong passwords make each try wait longer, even a right one', async () => {
  const { sign, pass } = await start();
  for (let i = 0; i < 6; i++) await sign('guess');
  expect(await sign('netro')).toMatchObject({ retryAfter: 1 });
  pass(1);
  expect(await sign('guess')).toMatchObject({ retryAfter: 2 });
  pass(2);
  expect(await sign('netro')).toMatchObject({ user: { id: 'owner' } });
});

test('a chosen password moves to another copy', async () => {
  const from = await start();
  await from.plugin.setPassword(from.scope, 'owner', 'my own password');
  const to = await start();
  const items = await Array.fromAsync(from.plugin.export(from.scope));
  async function* all() {
    yield* items;
  }
  expect(await to.plugin.import(to.scope, all())).toEqual({ moved: 1, left: [] });
  expect(await to.sign('my own password')).toMatchObject({ user: { id: 'owner' } });
});
