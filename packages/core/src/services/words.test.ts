import { expect, test } from 'vitest';
import { plain, when } from './words.js';

test('says when a schedule runs in plain words', () => {
  expect(when('0 9 * * *')).toBe('Every day at 09:00');
  expect(when('5 18 * * 7')).toBe('Every Sunday at 18:05');
  expect(when('15 * * * *')).toBe('Every hour, 15 minutes past');
  expect(when('2027-01-02T08:30:00')).toBe('Once, on 2027-01-02 at 08:30');
  expect(when('0 9 1 * *')).toBe('By the pattern "0 9 1 * *"');
});

test('says any value in plain text, with nothing left out', () => {
  expect(plain({ web: ['a.com', 'b.com'], files: true, runs: [] })).toBe(
    'web: a.com, b.com\nfiles: true\nruns: nothing',
  );
});
