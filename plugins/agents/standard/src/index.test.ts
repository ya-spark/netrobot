import { fakeCore, pluginChecks } from '@netrobot/plugin-sdk/testing';
import { describe, expect, test } from 'vitest';
import { standardAgents } from './index.js';

describe('every agents plugin must', () => {
  for (const { name, run } of pluginChecks('agents', { plugin: standardAgents })) {
    test(name, run);
  }
});

test('comes with the templates, and Netro first', async () => {
  const core = fakeCore();
  const agents = await standardAgents().start(core);
  expect((await agents.templates(core.scope())).map(({ name }) => name)).toEqual([
    'Netro',
    'Inbox',
    'Job search',
    'Daily briefing',
  ]);
});

test('refuses an agent with no name', async () => {
  const core = fakeCore();
  const agents = await standardAgents().start(core);
  const scope = core.scope();
  const agent = await agents.create(scope, { templateId: 'inbox' });
  await expect(agents.update(scope, agent.id, { name: ' ' })).rejects.toMatchObject({
    code: 'invalid',
  });
});
