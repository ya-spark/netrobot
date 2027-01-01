import { type Sheet, type SheetChange, type SheetTab, shifted } from '@netrobot/api';
import { expect, test } from 'vitest';
import { calculated, changesFrom, cleanSheet } from './sheet.js';

const sheetOf = (cells: Record<string, string>, rest: Partial<SheetTab> = {}): Sheet => ({
  tabs: [
    {
      ...{ id: 'a', name: 'Data', ...rest },
      cells: Object.fromEntries(Object.entries(cells).map(([name, text]) => [name, { in: text }])),
    },
  ],
});
const shows = (sheet: Sheet, tab = 0) =>
  Object.fromEntries(
    Object.entries(sheet.tabs[tab]!.cells).map(([name, cell]) => [name, cell.out ?? cell.in]),
  );
const made = (sheet: Sheet, ...changes: SheetChange[]) => calculated(sheet, changes);

test('a day stays the same day, however it is shown', () => {
  const one = made(sheetOf({ A1: '2027-02-01' }), {
    do: 'look',
    tabId: 'a',
    cells: 'A1:A2',
    look: { format: 'dd/mm/yyyy' },
  });
  expect(shows(one)['A1']).toBe('01/02/2027');
  const again = made(one, { do: 'enter', tabId: 'a', cells: { A2: '03/02/2027', B1: '=A2-A1' } });
  expect(shows(again)).toMatchObject({ A1: '01/02/2027', A2: '03/02/2027' });
  expect(made(calculated(again)).tabs[0]!.cells['A1']).toEqual(one.tabs[0]!.cells['A1']);
  expect(
    made(again, { do: 'look', tabId: 'a', cells: 'B1', look: { format: '0' } }).tabs[0]!.cells[
      'B1'
    ]!.out,
  ).toBe('2');
});

test('looks stay with their cells when rows come, and are kept when it is opened again', () => {
  const look = {
    ...{ bold: true, underline: true, strike: true, size: 12, color: '#112233', fill: '#ffee00' },
    ...{ wrap: true, align: 'center' as const },
  };
  const one = made(
    sheetOf({ B2: 'x' }),
    { do: 'look', tabId: 'a', cells: 'B2:C3', look },
    { do: 'lines', tabId: 'a', cells: 'B2:C3', which: 'outer', thick: true },
    { do: 'insert', tabId: 'a', what: 'rows', at: 1, count: 1 },
  );
  const { cells } = calculated(structuredClone(one)).tabs[0]!;
  expect(cells['B3']).toEqual({ in: 'x', look: { ...look, lines: 'TL' } });
  expect(cells['C4']!.look!.lines).toBe('RB');
  const off = made(one, {
    ...{ do: 'look', tabId: 'a', cells: 'B3' },
    look: { size: null, color: null, fill: null, wrap: null, lines: undefined },
  }).tabs[0]!.cells['B3']!.look;
  expect(off).toEqual({ bold: true, underline: true, strike: true, align: 'center', lines: 'TL' });
});

test('sorting moves whole rows with their formulas, and leaves what is empty at the end', () => {
  const one = made(
    sheetOf({
      ...{ A1: 'b', B1: '2', C1: '=B1*10' },
      ...{ A2: 'a', B2: '10', C2: '=B2*$D$1' },
      ...{ A3: 'c', C3: '=B3+1' },
      ...{ A4: 'd', B4: '-1', C4: '=B4*10', D1: '100' },
    }),
    { do: 'sort', tabId: 'a', cells: 'A1:C4', column: 'B', down: true },
  );
  expect(shows(one)).toEqual({
    ...{ A1: 'a', B1: '10', C1: '1000' },
    ...{ A2: 'b', B2: '2', C2: '20', A3: 'd', B3: '-1', C3: '-10' },
    ...{ A4: 'c', C4: '1', D1: '100' },
  });
  expect(one.tabs[0]!.cells['C1']!.in).toBe('=B1*$D$1');
});

test('tabs come, get another name and go, and formulas follow', () => {
  const one = made(
    sheetOf({ A1: '5' }),
    { do: 'add-tab', tabId: 'b', name: 'data' },
    { do: 'enter', tabId: 'b', cells: { A1: '=Data!A1*2' } },
    { do: 'rename-tab', tabId: 'a', name: 'My costs' },
    { do: 'move-tab', tabId: 'b', at: 0 },
  );
  expect(one.tabs.map(({ name }) => name)).toEqual(['data 2', 'My costs']);
  expect(one.tabs[0]!.cells['A1']).toEqual({ in: "='My costs'!A1*2", out: '10', is: 'number' });
  const less = made(one, { do: 'delete-tab', tabId: 'a' });
  expect(shows(less)['A1']).toBe('#REF!');
  expect(made(less, { do: 'delete-tab', tabId: 'b' }).tabs).toHaveLength(1);
});

test('a chart follows its cells, and has their real numbers', () => {
  const ref = (cells: string) => ({ tabId: 'a', cells });
  const chart = {
    ...{ id: 'c', type: 'bar' as const, title: 'T', at: 'E2', width: 400, height: 240 },
    ...{ labels: ref('A2:A3'), series: [{ name: ref('B1'), values: ref('B2:B3') }] },
  };
  const one = made(
    sheetOf({ B1: 'Cost', A2: 'x', A3: 'y', B2: '$1234.567', B3: '=B2/2' }),
    { do: 'chart', tabId: 'a', chart },
    { do: 'merge', tabId: 'a', cells: 'D1:E1' },
    { do: 'insert', tabId: 'a', what: 'rows', at: 1, count: 2 },
    { do: 'insert', tabId: 'a', what: 'columns', at: 1, count: 1 },
  );
  const [tab] = one.tabs;
  expect(tab!.merges).toEqual(['E3:F3']);
  expect(tab!.charts![0]).toMatchObject({
    ...{ at: 'F4', labels: ref('B4:B5') },
    data: { labels: ['x', 'y'], series: [{ name: 'Cost', values: [1234.567, 617.2835] }] },
  });
  const none = made(one, { do: 'delete', tabId: 'a', what: 'columns', at: 3, count: 1 });
  expect(none.tabs[0]!.charts).toEqual([]);
});

test('merging keeps the first cell only, a fill goes on counting, and names work', () => {
  const one = calculated(
    {
      ...sheetOf({ A1: '1', A2: '2', C1: 'x', D1: '7', F1: '=Rate*2' }),
      names: [{ name: 'Rate', formula: 'Data!$A$2' }],
    },
    [
      { do: 'merge', tabId: 'a', cells: 'C1:D2' },
      { do: 'fill', tabId: 'a', cells: 'A1:A2', to: 'A1:A5' },
    ],
  );
  expect(shows(one)).toEqual({ A1: '1', A2: '2', A3: '3', A4: '4', A5: '5', C1: 'x', F1: '4' });
  expect(made(one, { do: 'unmerge', tabId: 'a', cells: 'D2' }).tabs[0]!.merges).toEqual([]);
});

test('a formula moves as in a copy, and words, names and fixed cells stay', () => {
  expect(shifted(`=A1+$B1+C$2+"A1"+'My A1'!D4+LOG10(E5)+Tax2027x+SUM(A:B,3:4)`, 2, 1)).toBe(
    `=B3+$B3+D$2+"A1"+'My A1'!E6+LOG10(F7)+Tax2027x+SUM(B:C,5:6)`,
  );
  expect(shifted('=A1*Data!B9', -1, 0)).toBe('=#REF!*Data!B8');
});

test('an agent can use a tab it has just made', () => {
  const sheet = cleanSheet({ tabs: [{ id: 'a', name: 'Costs', cells: {} }] });
  const changes = changesFrom(sheet, [
    { do: 'add-tab', name: 'Plan' },
    { do: 'enter', tab: 'Plan', cells: { A1: 'Part', B1: 'Days', A2: 'One', B2: 5, A3: 'Two' } },
    { do: 'enter', tab: 'Plan', cells: { B3: 7 } },
    { do: 'chart', tab: 'plan', cells: 'A1:B3', type: 'pie', title: 'Days' },
    { do: 'merge', tab: 'Nowhere', cells: 'A1:B1' },
  ]);
  expect(changes.map((change) => change?.do)).toEqual([
    ...['add-tab', 'enter', 'enter', 'chart', undefined],
  ]);
  const made = calculated(
    sheet,
    changes.filter((change) => change !== undefined),
  );
  expect(made.tabs[1]).toMatchObject({
    name: 'Plan',
    charts: [{ type: 'pie', at: 'D1', data: { labels: ['One', 'Two'] } }],
  });
});
