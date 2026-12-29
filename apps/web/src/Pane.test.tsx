import type { ChatFile } from '@netro-runtime/contracts';
import { expect, it } from 'vitest';
import { canShow, rowsOf } from './Pane.js';

it('reads the rows of a CSV file, also with commas and lines inside quotes', () => {
  expect(rowsOf('a,b\r\n"1, ""one""","two\nlines"\n\n,last')).toEqual([
    ['a', 'b'],
    ['1, "one"', 'two\nlines'],
    ['', 'last'],
  ]);
  expect(rowsOf('a,b\tc', '\t')).toEqual([['a,b', 'c']]);
  expect(rowsOf('')).toEqual([]);
});

it('opens text beside the chat, and leaves the rest to be downloaded', () => {
  const file = (name: string, type: string, bytes = 10) => ({ name, type, bytes }) as ChatFile;
  expect(canShow(file('plan.md', ''))).toBe(true);
  expect(canShow(file('main.py', 'text/plain'))).toBe(true);
  expect(canShow(file('photo.png', 'image/png'))).toBe(false);
  expect(canShow(file('huge.txt', 'text/plain', 50_000_000))).toBe(false);
});
