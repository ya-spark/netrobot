import {
  blockAround,
  chartFrom,
  hasHead,
  type Sheet,
  type SheetTab,
  withoutTotals,
} from '@netrobot/api';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Grid } from './Grid.js';
import { printPage } from './print.js';
import { fitRows } from './sheet-sizes.js';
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

const looked: SheetTab = {
  ...tab,
  merges: ['A5:C5'],
  frozen: { rows: 1, columns: 0 },
  cells: {
    ...tab.cells,
    A1: { in: 'A title over all', look: { fill: '#1f4e79', color: '#ffffff' } },
    A5: { in: 'One wide cell' },
  },
  charts: [
    {
      ...{ id: 'c', type: 'bar', title: 'Costs', at: 'E2', width: 480, height: 280 },
      series: [{ values: { tabId: 'a', cells: 'B2:B3' } }],
      data: { labels: ['Design', 'Build'], series: [{ name: 'Cost', values: [4000, 10] }] },
    },
  ],
};

test('merged cells, colours, rows that stay and charts are drawn', () => {
  const html = renderToStaticMarkup(
    <Grid tab={looked} selection={{ anchor: spot, end: spot }} select={() => undefined} />,
  );
  expect(html).toContain('background:#1f4e79');
  expect(html).toContain('class="cell-back whole"');
  expect(html).toContain('class="grid-kept"');
  expect(html).toContain('Design: 4,000');
});

test('a sheet is printed with its merged cells, colours and charts', () => {
  const html = printPage({
    ...{ kind: 'sheet', name: 'Plan', content: { tabs: [looked] }, pictures: new Map() },
    ...{ paper: 'a4', notes: false },
  });
  expect(html).toContain('colSpan="3"');
  expect(html).toContain('#1f4e79');
  expect(html).toContain('<svg');
});

test('a chart takes its names from the first column, and leaves the total out', () => {
  const costs: SheetTab = {
    ...tab,
    cells: {
      ...{ A1: { in: 'Part' }, B1: { in: 'Cost' }, A2: { in: 'Design' }, A3: { in: 'Build' } },
      ...{ B2: { in: '5', is: 'number' }, B3: { in: '7', is: 'number' } },
      ...{ A4: { in: 'Total' }, B4: { in: '=SUM(B2:B3)', out: '12', is: 'number' } },
    },
  };
  const all = blockAround(costs, { row: 2, column: 2 });
  expect(all).toEqual({ top: 1, left: 1, bottom: 4, right: 2 });
  expect(hasHead(costs, all)).toBe(true);
  expect(withoutTotals(costs, all).bottom).toBe(3);
  expect(chartFrom(costs, withoutTotals(costs, all))).toMatchObject({
    labels: { cells: 'A2:A3' },
    series: [{ values: { cells: 'B2:B3' } }],
  });
});

test('a row grows with its words, and keeps the height someone gave it', () => {
  const wraps = (words: string, heights = {}): SheetTab => ({
    ...tab,
    heights,
    cells: { A1: { in: words, look: { wrap: true } } },
  });
  const long = 'words that need more than one line here';
  const heights = (before: SheetTab, after: SheetTab) => fitRows(before, 1, 9)(after);
  const [grown] = heights(wraps('a'), wraps(long));
  expect(grown).toMatchObject({ do: 'height', row: 1 });
  const { height } = grown as { height: number };
  expect(heights(wraps(long, { 1: height }), wraps('a', { 1: height }))).toMatchObject([
    { height: null },
  ]);
  expect(heights(wraps('b', { 1: 300 }), wraps('a', { 1: 300 }))).toEqual([]);
  expect(heights(wraps(long, { 1: 20 }), wraps(`${long} ${long}`, { 1: 20 }))).toEqual([]);
});
