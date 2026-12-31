import type { AgentPack } from '@netrobot/api';
import { expect, test } from 'vitest';
import { draftOf, fromPack, stepsOf } from './NewAgent.js';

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
  expect(draftOf({ ...making, newMemory: ' ' }, 'UTC')).toEqual({
    ...{ name: 'Homes', role: 'Finds homes', instructions: 'Look. With a skill.' },
    ...{ gatewayIds: [], libraryIds: [], memoryIds: ['own', 'shared'] },
    settings: [
      { label: 'City', value: '' },
      { label: 'Budget', value: '800000' },
    ],
    schedule: { cron: '0 8 * * 6', task: 'Look again.', timeZone: 'UTC' },
  });
  expect(draftOf({ ...making, withSchedule: false }, 'UTC')).not.toHaveProperty('schedule');
});
