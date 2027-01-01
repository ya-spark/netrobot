import type { Sheet, SheetTab } from '@netrobot/api';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Grid } from './Grid.js';
import { printPage } from './print.js';
import { besideNumbers, rowsIn, withDecimals } from './Sheets.js';

const tab: SheetTab = {
  id: 'a',
  name: 'Costs',
  cells: {
    A1: { in: 'Part', look: { bold: true } },
    B1: { in: 'Cost' },
    A2: { in: 'Design' },
    B2: { in: '4000', out: '$4,000', is: 'number' },
    A3: { in: 'Build' },
    B3: { in: '=B2/0', out: '#DIV/0!', is: 'error' },
  },
  parts: [],
};
const spot = { row: 1, column: 1 };

test('the grid draws only the cells in sight, and says what is wrong in one', () => {
  const far = { ...tab.cells, A15000: { in: 'far away' } };
  const html = renderToStaticMarkup(
    <Grid
      tab={{ ...tab, cells: far }}
      selection={{ anchor: spot, end: spot }}
      select={() => undefined}
    />,
  );
  expect(html).toContain('$4,000');
  expect(html).toContain('divides by zero');
  expect(html).not.toContain('=B2/0');
  expect(html).not.toContain('far away');
});

test('cells copied from Excel come in, also with lines and quotes in them', () => {
  expect(rowsIn('a\tb\r\n"two\nlines"\t"say ""hi"""\r\n')).toEqual([
    ['a', 'b'],
    ['two\nlines', 'say "hi"'],
  ]);
});

test('a number gets more or fewer decimals, and stays money', () => {
  expect(withDecimals('$#,##0.00', false)).toBe('$#,##0.0');
  expect(withDecimals('0%', true)).toBe('0.0%');
});

test('a sum takes the numbers above it', () => {
  const cells = { ...tab.cells, B3: { in: '10', is: 'number' as const } };
  expect(besideNumbers({ ...tab, cells }, { row: 4, column: 2 })).toBe('B2:B3');
  expect(besideNumbers({ ...tab, cells }, { row: 9, column: 6 })).toBeUndefined();
});

test('a sheet is printed as it shows its numbers, one page for each tab', () => {
  const content: Sheet = { tabs: [tab, { ...tab, id: 'b', name: 'Later' }] };
  const html = printPage({
    ...{ kind: 'sheet', name: 'Plan', content, pictures: new Map(), paper: 'a4', notes: false },
  });
  expect(html).toContain('size: 297mm 210mm');
  expect(html).toContain('<h2>Later</h2>');
  expect(html).toContain('$4,000');
  expect(html).not.toContain('=B2/0');
});
