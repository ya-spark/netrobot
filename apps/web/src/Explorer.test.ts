import { expect, test } from 'vitest';
import { rowsOf } from './Explorer.js';

test('a table is read as a spreadsheet would', () => {
  expect(rowsOf('Company,Pay\r\n"Oak, ""Ltd""",1\n"two\nlines",\n', ',')).toEqual([
    ['Company', 'Pay'],
    ['Oak, "Ltd"', '1'],
    ['two\nlines', ''],
  ]);
  expect(rowsOf('a\tb\n'.repeat(500), '\t')).toHaveLength(200);
});
