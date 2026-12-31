import type { AgentPack } from '@netrobot/api';
import { expect, test } from 'vitest';
import { draftOf, fromPack, stepsOf, usualOf } from './NewAgent.js';

const pack: AgentPack = {
  ...{ name: 'Homes', role: 'Finds homes', instructions: 'Look.', prompt: 'Look. With a skill.' },
  settings: [
    { id: 'city', label: 'City', type: 'text' },
    { id: 'budget', label: 'Budget', type: 'number', value: '800000' },
  ],
  schedule: { cron: '0 8 * * 6', task: 'Look again.' },
  tools: [{ id: 'web', name: 'Web search', here: true }],
  ...{ skills: [], shown: '', warnings: [] },
};

test('an agent from someone else gets no tools by itself, and asks for its settings', () => {
  const making = fromPack(pack);
  expect(making).toMatchObject({ gatewayIds: [], needs: pack.tools });
  expect(stepsOf(making)).toContain('settings');
  expect(stepsOf({ settings: [] })).not.toContain('settings');
  const usual = { model: { pluginId: 'openai', model: 'auto' }, libraryIds: ['default'] };
  expect(draftOf({ ...making, newMemory: ' ' }, 'UTC', usual)).toEqual({
    ...{ name: 'Homes', role: 'Finds homes', instructions: 'Look. With a skill.' },
    ...{ gatewayIds: [], memoryIds: ['own', 'shared'], ...usual },
    settings: [
      { label: 'City', value: '' },
      { label: 'Budget', value: '800000' },
    ],
    schedule: { cron: '0 8 * * 6', task: 'Look again.', timeZone: 'UTC' },
  });
  expect(draftOf({ ...making, withSchedule: false }, 'UTC', usual)).not.toHaveProperty('schedule');
  const folders = { libraryIds: ['a'], libraryFolders: { a: 'Homes', b: 'Old' } };
  expect(draftOf({ ...making, ...folders }, 'UTC', usual)).toMatchObject({
    libraryIds: ['a'],
    libraryFolders: { a: 'Homes' },
  });
});

test('OpenAI is chosen at first, or else a platform that works', () => {
  const models = [{ id: 'auto', name: 'Auto', contextTokens: 1, local: false, tools: true }];
  const claude = { pluginId: 'claude', name: 'Claude', models };
  const openai = { pluginId: 'openai', name: 'OpenAI', models };
  const libraries = [{ id: 'a' }, { id: 'b', isDefault: true }];
  expect(usualOf([claude, openai], libraries)).toEqual({
    model: { pluginId: 'openai', model: 'auto' },
    libraryIds: ['b'],
  });
  const off = { ...openai, models: [], problem: 'No key.' };
  expect(usualOf([off, claude], [])).toMatchObject({ model: { pluginId: 'claude' } });
  expect(usualOf([off], [])).not.toHaveProperty('model');
});
