import type { UsedBrand } from './brands.js';
/** What the sheets of NetroBot are. calculator.ts works them out. */
import type { SlideChart } from './slides.js';

export interface CellLook {
  /** How a number is shown, as Excel writes it: "0.00%". */
  format?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** Of the letters, in points. */
  size?: number;
  /** Of the letters, such as "#1a2b3c". */
  color?: string;
  /** Behind them. */
  fill?: string;
  align?: 'left' | 'center' | 'right';
  /** Long words go on below. */
  wrap?: boolean;
  /** At the top, right, bottom and left: "tb". A capital is a thick one. */
  lines?: string;
}

export interface SheetCell {
  /** What was typed: a number, words, or a formula that starts with "=". */
  in?: string;
  /** What it shows, if that is something else. Always from the calculation. */
  out?: string;
  /** What it shows is not words. */
  is?: 'number' | 'yesno' | 'error';
  /** The colour that its format gives it, such as red for less than nothing. */
  tone?: string;
  look?: CellLook;
}

/** Cells that something else points to. They keep their id when rows come and go above them. */
export interface SheetPart {
  id: string;
  /** Such as "B2:C5". Empty when all of them were deleted. */
  cells: string;
}

/** Cells in any tab. */
export interface CellsRef {
  tabId: string;
  cells: string;
}

/** A chart that lies over the cells. */
export interface SheetChart {
  id: string;
  type: SlideChart['type'];
  title: string;
  labels?: CellsRef;
  series: { name?: CellsRef; values: CellsRef }[];
  /** The cell at its top left corner. */
  at: string;
  width: number;
  height: number;
  /** What it shows now. Always from the cells. */
  data?: Pick<SlideChart, 'labels' | 'series'>;
}

export interface SheetTab {
  id: string;
  name: string;
  /** By their name, such as "B2". */
  cells: Record<string, SheetCell>;
  /** Of columns, such as "B", in pixels. */
  widths?: Record<string, number>;
  /** Of rows, such as "12". Nothing at all hides one, as with the widths. */
  heights?: Record<string, number>;
  /** Cells that are one, such as "A1:C1". */
  merges?: string[];
  /** So many rows and columns stay in sight. */
  frozen?: { rows: number; columns: number };
  charts?: SheetChart[];
  parts?: SheetPart[];
}

/** A name for cells that formulas can use. They come from Excel. */
export interface SheetName {
  name: string;
  formula: string;
  /** Only formulas in this tab know it. */
  tabId?: string;
}

export interface Sheet {
  tabs: SheetTab[];
  names?: SheetName[];
  brand?: UsedBrand;
}

export interface Spot {
  row: number;
  column: number;
}
/** From the top left to the bottom right, and both are in it. */
export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export type SheetChange =
  /** An empty text clears a cell. How it looks stays. */
  | { do: 'enter'; tabId: string; cells: Record<string, string> }
  /** Nothing in place of a look takes it away. */
  | {
      do: 'look';
      tabId: string;
      cells: string;
      look: { [name in keyof CellLook]: CellLook[name] | null };
    }
  | { do: 'insert' | 'delete'; tabId: string; what: 'rows' | 'columns'; at: number; count: number }
  /** With formulas that fit the new place. The target is as large as what is copied, or larger. */
  | { do: 'copy'; tabId: string; cells: string; to: string; toTabId?: string }
  /** As a row of cells goes on: 1, 2, 3, or a formula. */
  | { do: 'fill'; tabId: string; cells: string; to: string }
  | { do: 'width'; tabId: string; column: string; width: number }
  /** Without a height it is as high as usual. */
  | { do: 'height'; tabId: string; row: number; height: number | null }
  | {
      do: 'lines';
      tabId: string;
      cells: string;
      which: 'all' | 'outer' | 'top' | 'bottom' | 'left' | 'right' | 'none';
      thick?: boolean;
    }
  /** What the other cells had in them goes. */
  | { do: 'merge' | 'unmerge'; tabId: string; cells: string }
  | { do: 'freeze'; tabId: string; rows: number; columns: number }
  /** Whole rows of these cells change places. */
  | { do: 'sort'; tabId: string; cells: string; column: string; down: boolean }
  | { do: 'chart'; tabId: string; chart: SheetChart }
  | { do: 'delete-chart'; tabId: string; chartId: string }
  | { do: 'add-tab'; tabId: string; name: string }
  | { do: 'rename-tab'; tabId: string; name: string }
  | { do: 'delete-tab'; tabId: string }
  | { do: 'move-tab'; tabId: string; at: number };

export const mostRows = 20_000;
export const mostColumns = 500;
export const usualWidth = 104;
export const usualHeight = 28;
export const usualChart = { width: 480, height: 280 };
/** Of letters, in points. */
export const usualSize = 11;

export function columnName(column: number): string {
  let name = '';
  for (let left = column; left > 0; left = Math.floor((left - 1) / 26)) {
    name = String.fromCharCode(65 + ((left - 1) % 26)) + name;
  }
  return name;
}
export const columnNumber = (name: string) =>
  [...name.toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);

export const cellName = ({ row, column }: Spot) => `${columnName(column)}${row}`;

export function spotOf(name: string): Spot | undefined {
  const [, letters, digits] = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/.exec(name.trim()) ?? [];
  if (!letters || !digits) return undefined;
  const spot = { row: Number(digits), column: columnNumber(letters) };
  return spot.row <= mostRows && spot.column <= mostColumns ? spot : undefined;
}

export function rangeOf(name: string): CellRange | undefined {
  const [from, to = from, ...more] = name.split(':');
  const [a, b] = [spotOf(from ?? ''), spotOf(to ?? '')];
  return a && b && more.length === 0 ? around(a, b) : undefined;
}

export const around = (a: Spot, b: Spot): CellRange => ({
  top: Math.min(a.row, b.row),
  left: Math.min(a.column, b.column),
  bottom: Math.max(a.row, b.row),
  right: Math.max(a.column, b.column),
});

export function rangeName({ top, left, bottom, right }: CellRange): string {
  const from = cellName({ row: top, column: left });
  const to = cellName({ row: bottom, column: right });
  return from === to ? from : `${from}:${to}`;
}

/** Every cell of it, row by row. */
export function* spotsIn({ top, left, bottom, right }: CellRange): Generator<Spot> {
  for (let row = top; row <= bottom; row++) {
    for (let column = left; column <= right; column++) yield { row, column };
  }
}

/** All cells with something in them, from A1. Nothing if there are none. */
export function usedRange({ cells }: SheetTab): CellRange | undefined {
  let bottom = 0;
  let right = 0;
  for (const [name, { in: typed, out }] of Object.entries(cells)) {
    if (typed === undefined && out === undefined) continue;
    const { row, column } = spotOf(name)!;
    bottom = Math.max(bottom, row);
    right = Math.max(right, column);
  }
  return bottom === 0 ? undefined : { top: 1, left: 1, bottom, right };
}

export const shownIn = (cell: SheetCell | undefined) => cell?.out ?? cell?.in ?? '';

/** Where cells are after rows or columns came or went. Nothing if all of them went. */
export function moved(
  range: CellRange,
  { do: act, what, at, count }: Extract<SheetChange, { do: 'insert' | 'delete' }>,
): CellRange | undefined {
  const [from, to] = what === 'rows' ? (['top', 'bottom'] as const) : (['left', 'right'] as const);
  let [start, end] = [range[from], range[to]];
  if (act === 'insert') {
    if (at <= start) start += count;
    if (at <= end) end += count;
  } else {
    const last = at + count - 1;
    const before = (place: number) => Math.max(0, Math.min(place, last + 1) - at);
    const isGone = at <= start && end <= last;
    if (isGone) return undefined;
    [start, end] = [start - before(start), end - before(end + 1)];
  }
  return { ...range, [from]: start, [to]: end };
}

export const isIn = ({ row, column }: Spot, { top, left, bottom, right }: CellRange) =>
  row >= top && row <= bottom && column >= left && column <= right;
export const meet = (a: CellRange, b: CellRange) =>
  a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;

/** With all of the merged cells that it touches. */
export function withMerges({ merges }: SheetTab, range: CellRange): CellRange {
  const all = (merges ?? []).map((name) => rangeOf(name)!);
  let now = range;
  for (;;) {
    const more = all.find(
      (one) =>
        meet(one, now) &&
        (one.top < now.top ||
          one.left < now.left ||
          one.bottom > now.bottom ||
          one.right > now.right),
    );
    if (!more) return now;
    now = {
      top: Math.min(now.top, more.top),
      left: Math.min(now.left, more.left),
      bottom: Math.max(now.bottom, more.bottom),
      right: Math.max(now.right, more.right),
    };
  }
}

/** Names that formulas can use, and each only once. */
export function tabNameFor(wanted: string, others: string[]): string {
  const letters = [...wanted.replace(/[\\/?*:[\]]/g, ' ')];
  const isInside = (one: string) => one !== "'";
  const name =
    letters
      .slice(letters.findIndex(isInside), letters.findLastIndex(isInside) + 1)
      .join('')
      .trim()
      .slice(0, 31) || `Sheet${others.length + 1}`;
  const isFree = (one: string) => !others.some((two) => two.toLowerCase() === one.toLowerCase());
  for (let n = 2, free = name; ; n++) {
    if (isFree(free)) return free;
    free = /^Sheet\d+$/.test(name) ? `Sheet${others.length + n}` : `${name.slice(0, 27)} ${n}`;
  }
}

/** The cells around this one that are not empty, as far as they hang together. */
export function blockAround(tab: SheetTab, spot: Spot): CellRange {
  const used = usedRange(tab);
  const isFull = (row: number, column: number) =>
    shownIn(tab.cells[cellName({ row, column })]) !== '';
  let now = around(spot, spot);
  if (!used) return now;
  for (let grew = true; grew;) {
    grew = false;
    const { top, left, bottom, right } = now;
    const rowIsFull = (row: number) =>
      [...spotsIn({ top: row, bottom: row, left: Math.max(1, left - 1), right: right + 1 })].some(
        ({ column }) => isFull(row, column),
      );
    const columnIsFull = (column: number) =>
      [
        ...spotsIn({ left: column, right: column, top: Math.max(1, top - 1), bottom: bottom + 1 }),
      ].some(({ row }) => isFull(row, column));
    if (bottom < used.bottom && rowIsFull(bottom + 1)) now = { ...now, bottom: bottom + 1 };
    else if (top > 1 && rowIsFull(top - 1)) now = { ...now, top: top - 1 };
    else if (right < used.right && columnIsFull(right + 1)) now = { ...now, right: right + 1 };
    else if (left > 1 && columnIsFull(left - 1)) now = { ...now, left: left - 1 };
    else continue;
    grew = true;
  }
  return now;
}

/** Whether the first row says what the columns are. */
export function hasHead(tab: SheetTab, range: CellRange): boolean {
  if (range.top === range.bottom) return false;
  const cells = [...spotsIn({ ...range, bottom: range.top })];
  const head = cells.map((spot) => tab.cells[cellName(spot)]);
  if (head.some((cell) => cell?.is) || !head.some((cell) => shownIn(cell))) return false;
  const isBold = head.every((cell) => cell?.look?.bold || !shownIn(cell));
  return (
    isBold ||
    cells.some(({ row, column }) => tab.cells[cellName({ row: row + 1, column })]?.is === 'number')
  );
}

/** Without the rows at the end that add up those above them. */
export function withoutTotals(tab: SheetTab, range: CellRange): CellRange {
  let { bottom } = range;
  const adds = (row: number) =>
    [...spotsIn({ ...range, top: row, bottom: row })].some((spot) => {
      const typed = tab.cells[cellName(spot)]?.in ?? '';
      const refs = typed.startsWith('=')
        ? typed.match(/(?<![\w!])\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+/g)
        : [];
      return refs?.some((ref) => {
        const one = rangeOf(ref.replaceAll('$', ''));
        return one && one.top < one.bottom && one.top >= range.top - 1 && one.bottom === row - 1;
      });
    });
  while (bottom > range.top + 1 && adds(bottom)) bottom--;
  return { ...range, bottom };
}

/** Which cells a chart of this range shows: names above and to the left, unless they are numbers. */
export function chartFrom(
  tab: SheetTab,
  range: CellRange,
): Pick<SheetChart, 'labels' | 'series'> | undefined {
  const { top, left, bottom, right } = range;
  const numberAt = (row: number, column: number) =>
    Number(tab.cells[cellName({ row, column })]?.in ?? NaN);
  const is = (row: number, column: number) => tab.cells[cellName({ row, column })]?.is;
  // The names can also be right above what was chosen.
  const above = [...spotsIn({ ...range, top: top - 1, bottom: top - 1 })];
  const hasAbove =
    top > 1 &&
    above.every((spot) => !is(spot.row, spot.column) && shownIn(tab.cells[cellName(spot)]));
  const hasOwn = hasHead(tab, range);
  const firstRow = hasOwn ? top + 1 : top;
  const headRow = firstRow - 1;
  const isNames = [...spotsIn({ ...range, top: firstRow, right: left })].every(
    ({ row }) =>
      is(row, left) !== 'number' ||
      isDate(tab.cells[cellName({ row, column: left })]?.look?.format),
  );
  // 1, 2, 3 or 2027, 2028 count something, and are not what is counted.
  const isCount =
    bottom > firstRow &&
    [...spotsIn({ ...range, top: firstRow + 1, right: left })].every(
      ({ row }) => numberAt(row, left) === numberAt(row - 1, left) + 1,
    );
  const firstColumn = (isNames || isCount) && right > left ? left + 1 : left;
  const ref = (one: CellRange): CellsRef => ({ tabId: tab.id, cells: rangeName(one) });
  const series = [];
  for (let column = firstColumn; column <= right; column++) {
    const values = { top: firstRow, bottom, left: column, right: column };
    if (![...spotsIn(values)].some(({ row }) => is(row, column) === 'number')) continue;
    series.push({
      ...((hasOwn || hasAbove) && {
        name: ref({ top: headRow, bottom: headRow, left: column, right: column }),
      }),
      values: ref(values),
    });
  }
  if (series.length === 0) return undefined;
  return {
    ...(firstColumn > left && { labels: ref({ top: firstRow, bottom, left, right: left }) }),
    series,
  };
}

const dayLength = 86_400_000;
/** Whether a format shows a number as a day or a time. */
export const isDate = (format: string | undefined) =>
  format !== undefined &&
  /[ymdhs]/i.test(format.replace(/"[^"]*"|\\.|\[(?:\$|[a-z]{3,})[^\][]*\]|general/gi, ''));
/** The day and time of a number, as they can be typed: "2027-01-31 12:30". */
export function dayOf(value: number): string {
  const when = new Date(Date.UTC(1899, 11, 30) + Math.round(value * 86_400) * 1000);
  if (Number.isNaN(when.getTime())) return String(value);
  const [day = '', time = ''] = when.toISOString().slice(0, 19).split('T');
  const clock = time.replace(/:00$/, '');
  if (value < 1 && value >= 0) return clock;
  return when.getTime() % dayLength === 0 ? day : `${day} ${clock}`;
}

/** What to show for someone who changes it. */
export const typedIn = (cell: SheetCell | undefined): string =>
  cell?.in && cell.is === 'number' && isDate(cell.look?.format) && /^[\d.]+$/.test(cell.in)
    ? dayOf(Number(cell.in))
    : (cell?.in ?? '');

/** A formula as it is after a copy this far away. What has a "$" stays. */
export function shifted(formula: string, down: number, right: number): string {
  if (!formula.startsWith('=') || (down === 0 && right === 0)) return formula;
  const column = (fixed: string, letters: string) => {
    if (fixed) return fixed + letters;
    const next = columnNumber(letters) + right;
    return next >= 1 ? columnName(next) : undefined;
  };
  const row = (fixed: string, digits: string) => {
    const next = Number(digits) + (fixed ? 0 : down);
    return next >= 1 ? fixed + String(next) : undefined;
  };
  return formula.replace(
    // Words and names of tabs stay as they are, and so do functions such as LOG10( and other names.
    /"(?:[^"]|"")*"|'(?:[^']|'')*'!?|\[[^\][]*\]|(?<![\w.$])(?:(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})|(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})|(\$?)(\d{1,7}):(\$?)(\d{1,7}))(?![\w.(!])/g,
    (all, c1, c2, r1, r2, a1, a2, b1, b2, m1, m2, n1, n2) => {
      if (c2 !== undefined) {
        const [x, y] = [column(c1, c2), row(r1, r2)];
        return x && y ? x + y : '#REF!';
      }
      if (a2 !== undefined) {
        const [x, y] = [column(a1, a2), column(b1, b2)];
        return x && y ? `${x}:${y}` : '#REF!';
      }
      if (m2 !== undefined) {
        const [x, y] = [row(m1, m2), row(n1, n2)];
        return x && y ? `${x}:${y}` : '#REF!';
      }
      return all as string;
    },
  );
}
