import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  Calculator,
  type CellLook,
  columnName,
  columnNumber,
  type DocNode,
  mostColumns,
  mostRows,
  rangeOf,
  type Sheet,
  type SheetCell,
  type SheetChange,
  type SheetEngine,
  type SheetPart,
  type SheetTab,
  shownIn,
  spotOf,
  usedRange,
} from '@netrobot/api';
import { initSync, Model } from '@ironcalc/wasm';
import { paragraph } from './content.js';

const mostTabs = 50;
const mostCells = 50_000;
const mostParts = 500;
const mostTyped = 8000;

type Given = Record<string, unknown>;
const given = (value: unknown): Given =>
  typeof value === 'object' && value !== null ? (value as Given) : {};
const entries = (value: unknown) => Object.entries(given(value));

let isReady = false;
/** Changes a sheet and calculates it. The engine is loaded when the first sheet needs it. */
export function calculated(sheet: Sheet, changes: SheetChange[] = []): Sheet {
  if (!isReady) {
    const file = createRequire(import.meta.url).resolve('@ironcalc/wasm/wasm_bg.wasm');
    initSync({ module: readFileSync(file) });
    isReady = true;
  }
  const calculator = new Calculator(Model as unknown as SheetEngine);
  try {
    return calculator.change(sheet, changes);
  } finally {
    calculator.close();
  }
}

const id = (value: unknown) =>
  typeof value === 'string' && /^[\w-]{1,60}$/.test(value) ? value : undefined;

export function cleanLook(value: unknown): CellLook | undefined {
  const { format, bold, italic, align } = given(value);
  const look: CellLook = {
    ...(typeof format === 'string' && format && { format: format.slice(0, 120) }),
    ...(bold === true && { bold }),
    ...(italic === true && { italic }),
    ...((align === 'left' || align === 'center' || align === 'right') && { align }),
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

/** Names that formulas can use, and each only once. */
function tabName(value: unknown, before: SheetTab[]): string {
  const name =
    (typeof value === 'string' ? value : '')
      .replace(/[\\/?*:[\]]/g, ' ')
      .replace(/^'+|'+$/g, '')
      .trim()
      .slice(0, 31) || `Sheet${before.length + 1}`;
  const isFree = (one: string) =>
    !before.some((tab) => tab.name.toLowerCase() === one.toLowerCase());
  for (let n = 2, free = name; ; n++) {
    if (isFree(free)) return free;
    free = `${name.slice(0, 27)} ${n}`;
  }
}

export const emptySheet = (): Sheet => ({
  tabs: [{ id: randomUUID(), name: 'Sheet1', cells: {} }],
});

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
    const widths = Object.fromEntries(
      entries(tab['widths']).flatMap(([name, width]) =>
        /^[A-Z]{1,3}$/.test(name) &&
        columnNumber(name) <= mostColumns &&
        typeof width === 'number' &&
        width >= 20 &&
        width <= 1000
          ? [[name, Math.round(width)]]
          : [],
      ),
    );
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
      name: tabName(tab['name'], tabs),
      cells,
      ...(Object.keys(widths).length > 0 && { widths }),
      ...(parts.length > 0 && { parts }),
    });
  }
  return tabs.length === 0 ? emptySheet() : calculated({ tabs });
}

/** With the parts that were made while the one who saves it did not see them. */
export function withPartsOf(before: Sheet, next: Sheet): Sheet {
  return {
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
  const bare = calculated(sheet, [
    { do: 'look', tabId: tab.id, cells, look: { format: '0.##########' } },
  ]);
  const same = bare.tabs.find(({ id }) => id === tab.id)!;
  return rowsOf(same, cells).map((row) =>
    row.map((cell) => {
      if (cell.is !== 'number') return undefined;
      const value = Number(shownIn(cell));
      return Number.isFinite(value) ? value : undefined;
    }),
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

const whole = (value: unknown, usual: number, most: number) => {
  const number = Math.floor(Number(value ?? usual));
  return number >= 1 && number <= most ? number : undefined;
};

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
  if (all['do'] === 'look') {
    const { cells } = all;
    const look = cleanLook(all['look']);
    const off = entries(all['look']).flatMap(([name, value]) =>
      ['bold', 'italic', 'align', 'format'].includes(name) && (value === false || value === null)
        ? [[name, null]]
        : [],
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

/** The changes in an answer of a model, each as JSON in a tag. */
export function changesIn(
  sheet: Sheet,
  answer: string,
): { changes: SheetChange[]; missed: number } {
  const changes: SheetChange[] = [];
  let missed = 0;
  for (const [, inside = ''] of answer.matchAll(/<change>([\s\S]*?)(?:<\/change>|$)/g)) {
    let change: SheetChange | undefined;
    try {
      change = changeFrom(
        sheet,
        JSON.parse(inside.slice(inside.indexOf('{'), inside.lastIndexOf('}') + 1)),
      );
    } catch {
      // It is counted.
    }
    if (change) changes.push(change);
    else missed++;
  }
  return { changes, missed };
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

/** What was typed in the cells that these changes touch. All of it, if they move cells. */
export function touched(sheet: Sheet, changes: SheetChange[]): Record<string, string> {
  const was: Record<string, string> = {};
  for (const change of changes) {
    const tab = sheet.tabs.find(({ id }) => id === change.tabId);
    if (!tab || change.do === 'look') continue;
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
