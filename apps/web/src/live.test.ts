import type { ChatFile, JobEvent } from '@netro-runtime/contracts';
import { expect, it } from 'vitest';
import { begin, follow, writtenBy } from './live.js';

const after = (...events: [number, JobEvent][]) =>
  events.reduce((live, [at, event]) => follow(live, event, at), begin('job', 0));

it('counts the time until the answer begins', () => {
  const live = after(
    [1000, { type: 'thinking', text: 'Let me' }],
    [2000, { type: 'thinking', text: ' see.' }],
    [3000, { type: 'text', text: 'It is ' }],
    [9000, { type: 'text', text: 'four.' }],
  );
  expect(live.text).toBe('It is four.');
  expect(live.trail).toEqual({ steps: [{ type: 'thinking', text: 'Let me see.' }], ms: 3000 });
});

it('moves what was said to the steps when the agent goes on', () => {
  const live = after(
    [1000, { type: 'text', text: 'First a look.' }],
    [2000, { type: 'thinking', text: 'Hm.' }],
    [5000, { type: 'text', text: 'Done.' }],
  );
  expect(live.text).toBe('Done.');
  expect(live.trail).toEqual({
    steps: [
      { type: 'text', text: 'First a look.' },
      { type: 'thinking', text: 'Hm.' },
    ],
    ms: 4000,
  });
});

it('starts over from what the server knows, and says no answer twice', () => {
  const live = after(
    [0, { type: 'text', text: 'Hel' }],
    [1000, { type: 'error', message: 'Lost.' }],
    [2000, { type: 'trail', trail: { steps: [], ms: 700 }, text: 'Hello' }],
    [3000, { type: 'text', text: ' there' }],
  );
  expect(live.text).toBe('Hello there');
  expect(live.trail.ms).toBe(700);
  expect(live.problem).toBeUndefined();
});

it('shows only the newest version of a file under an answer', () => {
  const file = (id: string, name: string, jobId: string, version?: number) =>
    ({ id, name, jobId, ...(version && { version }) }) as ChatFile;
  const files = [
    file('1', 'plan.md', 'a', 1),
    file('2', 'plan.md', 'b', 2),
    file('3', 'plan.md', 'b', 3),
    file('4', 'photo.png', 'b'),
  ];
  expect(writtenBy(files, 'b').map(({ id }) => id)).toEqual(['3']);
  expect(writtenBy(files, undefined)).toEqual([]);
});
