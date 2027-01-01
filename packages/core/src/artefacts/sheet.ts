import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  Calculator,
  cellName,
  type CellLook,
  type CellsRef,
  chartFrom,
  columnName,
  columnNumber,
  type DocNode,
  meet,
  mostColumns,
  mostRows,
  rangeName,
  rangeOf,
  type Sheet,
  type SheetCell,
  type SheetChange,
  type SheetChart,
  type SheetEngine,
  type SheetName,
  type SheetPart,
  type SheetTab,
  shownIn,
  spotOf,
  spotsIn,
  tabNameFor,
  usedRange,
  usualChart,
} from '@netrobot/api';
import { initSync, Model } from '@ironcalc/wasm';
import { paragraph } from './content.js';

const mostTabs = 50;
export const mostCells = 50_000;
const mostParts = 500;
const mostTyped = 8000;
const mostCharts = 50;
const mostSeries = 30;

type Given = Record<string, unknown>;
const given = (value: unknown): Given =>
  typeof value === 'object' && value !== null ? (value as Given) : {};
const entries = (value: unknown) => Object.entries(given(value));

let isReady = false;
/** Works with the engine, which is loaded when the first sheet needs it. */
export function calculating<T>(work: (calculator: Calculator) => T): T {
  if (!isReady) {
    const file = createRequire(import.meta.url).resolve('@ironcalc/wasm/wasm_bg.wasm');
    initSync({ module: readFileSync(file) });
    isReady = true;
  }
  const calculator = new Calculator(Model as unknown as SheetEngine);
  try {
    return work(calculator);
  } finally {
    calculator.close();
  }
}

/** Changes a sheet and calculates it. */
export const calculated = (sheet: Sheet, changes: SheetChange[] = []): Sheet =>
  calculating((calculator) => calculator.change(sheet, changes));

const whole = (value: unknown, usual: number, most: number) => {
  const number = Math.floor(Number(value ?? usual));
  return number >= 1 && number <= most ? number : undefined;
};
const id = (value: unknown) =>
  typeof value === 'string' && /^[\w-]{1,60}$/.test(value) ? value : undefined;

const colour = (value: unknown) =>
  typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;

export function cleanLook(value: unknown): CellLook | undefined {
  const all = given(value);
  const { format, size, align, lines } = all;
  const on = (name: 'bold' | 'italic' | 'underline' | 'strike' | 'wrap') =>
    all[name] === true && { [name]: true };
  const [color, fill] = [colour(all['color']), colour(all['fill'])];
  const look: CellLook = {
    ...(typeof format === 'string' && format && { format: format.slice(0, 120) }),
    ...{ ...on('bold'), ...on('italic'), ...on('underline'), ...on('strike'), ...on('wrap') },
    ...(typeof size === 'number' && size >= 6 && size <= 72 && { size }),
    ...(color && { color }),
    ...(fill && { fill }),
    ...((align === 'left' || align === 'center' || align === 'right') && { align }),
    ...(typeof lines === 'string' && /^[trbl]{1,4}$/i.test(lines) && { lines }),
  };
  return Object.keys(look).length > 0 ? look : undefined;
}

/** What was typed, in the form in which it is kept. */
const typed = (value: unknown) =>
  typeof value === 'number' || typeof value === 'boolean'
    ? String(value).toUpperCase()
    : typeof value === 'string'
      ? // A cell of a table in a text has no line ends.
        value.replace(/\r\n?/g, '\n').slice(0, mostTyped)
      : '';

export const emptySheet = (): Sheet => ({
  tabs: [{ id: randomUUID(), name: 'Sheet1', cells: {} }],
});

const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

export function cleanChart(value: unknown, tabIds: string[]): SheetChart | undefined {
  const all = given(value);
  const ref = (one: unknown): CellsRef | undefined => {
    const { tabId, cells } = given(one);
    if (typeof cells !== 'string' || typeof tabId !== 'string') return undefined;
    const range = rangeOf(cells);
    return range && tabIds.includes(tabId) ? { tabId, cells: rangeName(range) } : undefined;
  };
  const series = list(all['series'])
    .slice(0, mostSeries)
    .flatMap((one) => {
      const [name, values] = [ref(given(one)['name']), ref(given(one)['values'])];
      return values ? [{ ...(name && { name }), values }] : [];
    });
  if (series.length === 0) return undefined;
  const { type, title, at } = all;
  const labels = ref(all['labels']);
  const size = (one: unknown, usual: number) =>
    typeof one === 'number' && one >= 120 && one <= 2000 ? Math.round(one) : usual;
  return {
    id: id(all['id']) ?? randomUUID(),
    type: type === 'line' || type === 'pie' ? type : 'bar',
    title: typeof title === 'string' ? title.slice(0, 200) : '',
    ...(labels && { labels }),
    series,
    at: typeof at === 'string' && spotOf(at) ? at : 'A1',
    width: size(all['width'], usualChart.width),
    height: size(all['height'], usualChart.height),
  };
}

/** With only what is known. What the cells show is calculated again, whoever sent it. */
export function cleanSheet(value: unknown): Sheet {
  const all = given(value)['tabs'];
  const tabs: SheetTab[] = [];
  let count = 0;
  for (const one of (Array.isArray(all) ? all : []).slice(0, mostTabs)) {
    const tab = given(one);
    const cells: Record<string, SheetCell> = {};
    for (const [name, inside] of entries(tab['cells'])) {
      const spot = spotOf(name);
      if (!spot || count >= mostCells) continue;
      const text = typed(given(inside)['in']);
      const look = cleanLook(given(inside)['look']);
      if (text === '' && !look) continue;
      cells[`${columnName(spot.column)}${spot.row}`] = {
        ...(text !== '' && { in: text }),
        ...(look && { look }),
      };
      count++;
    }
    const sizes = (given: unknown, isKnown: (name: string) => boolean) =>
      Object.fromEntries(
        entries(given).flatMap(([name, size]) =>
          isKnown(name) && typeof size === 'number' && (size === 0 || (size >= 12 && size <= 1000))
            ? [[name, Math.round(size)]]
            : [],
        ),
      );
    const widths = sizes(
      tab['widths'],
      (name) => /^[A-Z]{1,3}$/.test(name) && columnNumber(name) <= mostColumns,
    );
    const heights = sizes(
      tab['heights'],
      (name) => /^[1-9]\d{0,5}$/.test(name) && Number(name) <= mostRows,
    );
    const merges: string[] = [];
    for (const one of list(tab['merges']).slice(0, mostParts)) {
      const range = typeof one === 'string' ? rangeOf(one) : undefined;
      if (!range || (range.top === range.bottom && range.left === range.right)) continue;
      if (!merges.some((name) => meet(rangeOf(name)!, range))) merges.push(rangeName(range));
    }
    const frozen = {
      rows: whole(given(tab['frozen'])['rows'], 0, 50) ?? 0,
      columns: whole(given(tab['frozen'])['columns'], 0, 20) ?? 0,
    };
    const parts = (Array.isArray(tab['parts']) ? tab['parts'] : [])
      .slice(0, mostParts)
      .flatMap((one): SheetPart[] => {
        const { id: partId, cells } = given(one);
        const known = id(partId);
        if (!known || typeof cells !== 'string') return [];
        return [{ id: known, cells: rangeOf(cells) ? cells : '' }];
      });
    tabs.push({
      id: id(tab['id']) ?? randomUUID(),
      name: tabNameFor(
        typeof tab['name'] === 'string' ? tab['name'] : '',
        tabs.map(({ name }) => name),
      ),
      cells,
      ...(Object.keys(widths).length > 0 && { widths }),
      ...(Object.keys(heights).length > 0 && { heights }),
      ...(merges.length > 0 && { merges }),
      ...(frozen.rows + frozen.columns > 0 && { frozen }),
      ...(parts.length > 0 && { parts }),
    });
  }
  if (tabs.length === 0) return emptySheet();
  const ids = tabs.map(({ id }) => id);
  for (const [at, tab] of tabs.entries()) {
    const charts = list(given(list(all)[at])['charts'])
      .slice(0, mostCharts)
      .flatMap((one) => cleanChart(one, ids) ?? []);
    if (charts.length > 0) tab.charts = charts;
  }
  const names = list(given(value)['names'])
    .slice(0, mostParts)
    .flatMap((one): SheetName[] => {
      const { name, formula, tabId } = given(one);
      if (typeof name !== 'string' || !/^[\p{L}_][\p{L}\d_.]{0,80}$/u.test(name)) return [];
      if (typeof formula !== 'string' || formula.length > 1000) return [];
      if (tabId !== undefined && !ids.includes(String(tabId))) return [];
      return [{ name, formula, ...(tabId !== undefined && { tabId: String(tabId) }) }];
    });
  return calculated({ tabs, ...(names.length > 0 && { names }) });
}

/** With the parts that were made while the one who saves it did not see them. */
export function withPartsOf(before: Sheet, next: Sheet): Sheet {
  return {
    ...next,
    tabs: next.tabs.map((tab) => {
      const known = tab.parts ?? [];
      const missing = (before.tabs.find(({ id }) => id === tab.id)?.parts ?? []).filter(
        (part) => !known.some(({ id }) => id === part.id),
      );
      return missing.length > 0 ? { ...tab, parts: [...known, ...missing] } : tab;
    }),
  };
}

/** The part with these cells, which is made if there is none yet. */
export function withPart(
  sheet: Sheet,
  tabId: string | undefined,
  cells: string,
): { sheet: Sheet; partId: string } | undefined {
  const tab = tabId ? sheet.tabs.find(({ id }) => id === tabId) : sheet.tabs[0];
  if (!tab || !rangeOf(cells)) return undefined;
  const there = tab.parts?.find((part) => part.cells === cells);
  if (there) return { sheet, partId: there.id };
  if ((tab.parts?.length ?? 0) >= mostParts) return undefined;
  const part = { id: randomUUID(), cells };
  return {
    partId: part.id,
    sheet: {
      ...sheet,
      tabs: sheet.tabs.map((one) =>
        one === tab ? { ...one, parts: [...(one.parts ?? []), part] } : one,
      ),
    },
  };
}

export function partIn(sheet: Sheet, partId: string): { tab: SheetTab; cells: string } | undefined {
  for (const tab of sheet.tabs) {
    const part = tab.parts?.find(({ id }) => id === partId);
    if (part) return { tab, cells: part.cells };
  }
  return undefined;
}

/** The cells of a part, row by row. */
export function rowsOf({ cells }: SheetTab, name: string): SheetCell[][] {
  const range = rangeOf(name);
  if (!range) return [];
  const rows: SheetCell[][] = [];
  for (let row = range.top; row <= range.bottom; row++) {
    const all: SheetCell[] = [];
    for (let column = range.left; column <= range.right; column++) {
      all.push(cells[`${columnName(column)}${row}`] ?? {});
    }
    rows.push(all);
  }
  return rows;
}

const isRight = ({ is, look }: SheetCell) =>
  look?.align === 'right' || (is === 'number' && look?.align === undefined);

/** As a table for a document. A first row in bold is its head. */
export function tableOf(rows: SheetCell[][]): DocNode {
  const isHead = rows.length > 1 && rows[0]!.every((cell) => cell.look?.bold || !shownIn(cell));
  return {
    type: 'table',
    content: rows.map((cells, at) => ({
      type: 'tableRow',
      content: cells.map((cell) => {
        const marks = [
          ...(cell.look?.bold && !(isHead && at === 0) ? [{ type: 'bold' }] : []),
          ...(cell.look?.italic ? [{ type: 'italic' }] : []),
        ];
        const text = shownIn(cell);
        return {
          type: isHead && at === 0 ? 'tableHeader' : 'tableCell',
          ...(isRight(cell) && { attrs: { align: 'right' } }),
          content: [
            paragraph(text ? [{ type: 'text', text, ...(marks.length > 0 && { marks }) }] : []),
          ],
        };
      }),
    })),
  };
}

/** The numbers in these cells as they are, without the look they have. */
export function valuesOf(sheet: Sheet, tab: SheetTab, cells: string): (number | undefined)[][] {
  const range = rangeOf(cells);
  if (!range) return [];
  const names = [...spotsIn(range)].map(cellName);
  const values = calculating((calculator) => calculator.values(sheet, tab.id, names));
  const wide = range.right - range.left + 1;
  return Array.from({ length: names.length / wide }, (_, at) =>
    values.slice(at * wide, (at + 1) * wide),
  );
}

// For agents.

/** As agents read it: what was typed, and what it shows if that is something else. */
export const sheetText = ({ tabs }: Sheet): string =>
  tabs
    .map((tab) => {
      const used = usedRange(tab);
      const lines = used
        ? rowsOf(tab, `A1:${columnName(used.right)}${used.bottom}`).flatMap((row, at) => {
            const cells = row.flatMap(({ in: typed, out }, n) => {
              if (typed === undefined && out === undefined) return [];
              const shows = out !== undefined ? ` (shows ${JSON.stringify(out)})` : '';
              return [`${columnName(n + 1)}${at + 1}: ${JSON.stringify(typed ?? '')}${shows}`];
            });
            return cells.length > 0 ? [cells.join(', ')] : [];
          })
        : ['(empty)'];
      return `Tab "${tab.name}"\n${lines.join('\n')}`;
    })
    .join('\n\n');

export const sheetWords = ({ tabs }: Sheet): string =>
  tabs
    .map((tab) => {
      const used = usedRange(tab);
      return used
        ? rowsOf(tab, `A1:${columnName(used.right)}${used.bottom}`)
            .map((row) => row.map(shownIn).filter(Boolean).join('  '))
            .filter(Boolean)
            .join('\n')
        : '';
    })
    .filter(Boolean)
    .join('\n');

/** The first tab, for programs that open tables of text. */
export function toCsv({ tabs: [tab] }: Sheet): Uint8Array {
  const used = usedRange(tab!);
  const rows = used ? rowsOf(tab!, `A1:${columnName(used.right)}${used.bottom}`) : [];
  const cell = (text: string) => (/[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  // What another program would take for a formula is words there too.
  const safe = (one: SheetCell) => {
    const text = shownIn(one);
    return !one.is && /^[=+\-@\t]/.test(text) ? `'${text}` : text;
  };
  const text = rows.map((row) => row.map((one) => cell(safe(one))).join(',')).join('\r\n');
  return new TextEncoder().encode(`\ufeff${text}\r\n`);
}

const lookNames = [
  ...['bold', 'italic', 'underline', 'strike', 'wrap', 'align', 'format'],
  ...['size', 'color', 'fill'],
];

/** One change, as an agent writes it. Nothing if it makes no sense. */
export function changeFrom(sheet: Sheet, value: unknown): SheetChange | undefined {
  const all = given(value);
  const wanted = typeof all['tab'] === 'string' ? all['tab'].toLowerCase() : undefined;
  const tab =
    wanted === undefined
      ? sheet.tabs[0]
      : sheet.tabs.find(({ name }) => name.toLowerCase() === wanted);
  if (!tab) return undefined;
  const tabId = tab.id;
  if (all['do'] === 'enter') {
    const cells = entries(all['cells']).flatMap(([name, text]) =>
      spotOf(name) ? [[name.toUpperCase().replaceAll('$', ''), typed(text)]] : [],
    );
    return cells.length > 0
      ? { do: 'enter', tabId, cells: Object.fromEntries(cells) as Record<string, string> }
      : undefined;
  }
  const range = typeof all['cells'] === 'string' ? rangeOf(all['cells']) : undefined;
  if (range && (all['do'] === 'merge' || all['do'] === 'unmerge')) {
    return { do: all['do'], tabId, cells: rangeName(range) };
  }
  if (range && all['do'] === 'lines') {
    const which = (['all', 'outer', 'top', 'bottom', 'left', 'right', 'none'] as const).find(
      (one) => one === all['which'],
    );
    const thick = all['thick'] === true;
    return { do: 'lines', tabId, cells: rangeName(range), which: which ?? 'all', thick };
  }
  if (range && all['do'] === 'sort') {
    const by = typeof all['by'] === 'string' ? all['by'].toUpperCase() : '';
    const column = /^[A-Z]{1,3}$/.test(by) ? by : columnName(range.left);
    const down = all['down'] === true;
    return { do: 'sort', tabId, cells: rangeName(range), column, down };
  }
  if (range && all['do'] === 'chart') {
    const found = chartFrom(tab, range);
    const beside = { row: range.top, column: Math.min(mostColumns, range.right + 2) };
    const at = typeof all['at'] === 'string' && spotOf(all['at']) ? all['at'] : cellName(beside);
    const { type, title } = all;
    const chart = found && cleanChart({ ...found, type, title, at }, [tabId]);
    return chart && { do: 'chart', tabId, chart };
  }
  const name = typeof all['name'] === 'string' ? all['name'].trim() : '';
  if (all['do'] === 'add-tab' && name) return { do: 'add-tab', tabId: randomUUID(), name };
  if (all['do'] === 'rename-tab' && name) return { do: 'rename-tab', tabId, name };
  if (all['do'] === 'look') {
    const { cells } = all;
    const look = cleanLook(all['look']);
    const off = entries(all['look']).flatMap(([name, value]) =>
      lookNames.includes(name) && (value === false || value === null) ? [[name, null]] : [],
    );
    if (typeof cells !== 'string' || !rangeOf(cells) || (!look && off.length === 0)) {
      return undefined;
    }
    return { do: 'look', tabId, cells, look: { ...look, ...Object.fromEntries(off) } };
  }
  if (all['do'] === 'insert' || all['do'] === 'delete') {
    const what = all['what'] === 'columns' ? 'columns' : 'rows';
    const place = all['at'];
    const at =
      typeof place === 'string' && /^[a-z]{1,3}$/i.test(place)
        ? columnNumber(place)
        : whole(place, 0, what === 'rows' ? mostRows : mostColumns);
    const count = whole(all['count'], 1, 1000);
    return at && count ? { do: all['do'], tabId, what, at, count } : undefined;
  }
  return undefined;
}

/** Changes one after the other, where one can need what those before it made. */
export function changesFrom(sheet: Sheet, values: unknown[]): (SheetChange | undefined)[] {
  let now = sheet;
  let waiting: SheetChange[] = [];
  return values.map((value) => {
    if (waiting.length > 0 && ['chart', 'rename-tab'].includes(String(given(value)['do']))) {
      now = calculated(now, waiting);
      waiting = [];
    }
    const change = changeFrom(now, value);
    if (change) waiting.push(change);
    if (change?.do === 'add-tab' || change?.do === 'rename-tab') {
      now = calculated(now, waiting);
      waiting = [];
    }
    return change;
  });
}

/** The changes in an answer of a model, each as JSON in a tag. */
export function changesIn(
  sheet: Sheet,
  answer: string,
): { changes: SheetChange[]; missed: number } {
  const all = [...answer.matchAll(/<change>([\s\S]*?)(?:<\/change>|$)/g)].map(([, inside = '']) => {
    try {
      return JSON.parse(inside.slice(inside.indexOf('{'), inside.lastIndexOf('}') + 1)) as unknown;
    } catch {
      return undefined;
    }
  });
  const changes = changesFrom(sheet, all).filter((one) => one !== undefined);
  return { changes, missed: all.length - changes.length };
}

/** A new sheet, as an agent gives it: tabs with rows of cells, and how some of them look. */
export function sheetFrom(value: unknown): Sheet | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const tabs = value.map((one) => {
    const { name, rows, looks } = given(one);
    const cells: Record<string, SheetCell> = {};
    for (const [row, all] of (Array.isArray(rows) ? rows : []).entries()) {
      for (const [column, text] of (Array.isArray(all) ? all : []).entries()) {
        if (text !== null && text !== '') {
          cells[`${columnName(column + 1)}${row + 1}`] = { in: typed(text) };
        }
      }
    }
    return { name, cells, looks: Array.isArray(looks) ? looks : [] };
  });
  const sheet = cleanSheet({ tabs });
  const dressed = tabs.flatMap(({ looks }, at) =>
    looks.flatMap((look) => {
      const tab = sheet.tabs[at]?.name;
      return changeFrom(sheet, { ...given(look), do: 'look', tab }) ?? [];
    }),
  );
  return calculated(sheet, dressed);
}

const looksOnly = ['look', 'lines'];

/** What was typed in the cells that these changes touch. All of it, if they move cells. */
export function touched(sheet: Sheet, changes: SheetChange[]): Record<string, string> {
  const was: Record<string, string> = {};
  for (const change of changes) {
    const tab = sheet.tabs.find(({ id }) => id === change.tabId);
    if (!tab || !('cells' in change || 'what' in change) || looksOnly.includes(change.do)) continue;
    const names = Object.keys(change.do === 'enter' ? change.cells : tab.cells);
    for (const name of names) was[`${tab.id}/${name}`] = tab.cells[name]?.in ?? '';
  }
  return was;
}

/** With these changes, or nothing if the cells were changed since. */
export function withChanges(
  sheet: Sheet,
  changes: SheetChange[],
  was: Record<string, string>,
): Sheet | undefined {
  const now = touched(sheet, changes);
  const names = new Set([...Object.keys(now), ...Object.keys(was)]);
  if ([...names].some((name) => (now[name] ?? '') !== (was[name] ?? ''))) return undefined;
  return calculated(sheet, changes);
}
