/** What the sheets of NetroBot are, and how they are calculated in the browser and on the server. */

export interface CellLook {
  /** How a number is shown, as Excel writes it: "0.00%". */
  format?: string;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
}

export interface SheetCell {
  /** What was typed: a number, words, or a formula that starts with "=". */
  in?: string;
  /** What it shows, if that is something else. Always from the calculation. */
  out?: string;
  /** What it shows is not words. */
  is?: 'number' | 'yesno' | 'error';
  look?: CellLook;
}

/** Cells that something else points to. They keep their id when rows come and go above them. */
export interface SheetPart {
  id: string;
  /** Such as "B2:C5". Empty when all of them were deleted. */
  cells: string;
}

export interface SheetTab {
  id: string;
  name: string;
  /** By their name, such as "B2". */
  cells: Record<string, SheetCell>;
  /** Of columns, such as "B", in pixels. */
  widths?: Record<string, number>;
  parts?: SheetPart[];
}

export interface Sheet {
  tabs: SheetTab[];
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
  | { do: 'width'; tabId: string; column: string; width: number };

export const mostRows = 20_000;
export const mostColumns = 500;
export const usualWidth = 104;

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

/** What is used here of IronCalc, which calculates. */
export interface SheetModel {
  setUserInput(sheet: number, row: number, column: number, input: string): void;
  getCellContent(sheet: number, row: number, column: number): string;
  updateRangeStyle(
    range: { sheet: number; row: number; column: number; width: number; height: number },
    path: string,
    value: string,
  ): void;
  rangeClearContents(sheet: number, top: number, left: number, bottom: number, right: number): void;
  rangeClearAll(sheet: number, top: number, left: number, bottom: number, right: number): void;
  insertRows(sheet: number, row: number, count: number): void;
  insertColumns(sheet: number, column: number, count: number): void;
  deleteRows(sheet: number, row: number, count: number): void;
  deleteColumns(sheet: number, column: number, count: number): void;
  newSheet(): void;
  renameSheet(sheet: number, name: string): void;
  setSelectedSheet(sheet: number): void;
  setSelectedCell(row: number, column: number): void;
  setSelectedRange(top: number, left: number, bottom: number, right: number): void;
  copyToClipboard(): { data: unknown; range: [number, number, number, number] };
  pasteFromClipboard(
    sheet: number,
    range: [number, number, number, number],
    data: never,
    isCut: boolean,
  ): void;
  pauseEvaluation(): void;
  resumeEvaluation(): void;
  evaluate(): void;
  getCellsBlock(
    sheet: number,
    row: number,
    column: number,
    width: number,
    height: number,
  ): {
    styles: {
      style: {
        num_fmt: string;
        font: { b?: boolean; i?: boolean };
        alignment?: { horizontal: string };
      };
    }[];
    style_indices: number[];
    texts: { row: number; column: number; text: string; cell_type: number }[];
  };
  getCellArrayStructure(
    sheet: number,
    row: number,
    column: number,
  ): string | { DynamicAnchor: [number, number] } | object;
  free(): void;
}
export type SheetEngine = new (
  name: string,
  locale: string,
  timezone: string,
  language: string,
) => SheetModel;

const kinds: Record<number, NonNullable<SheetCell['is']>> = {
  1: 'number',
  4: 'yesno',
  16: 'error',
};
const aligns = ['left', 'center', 'right'];
/** What the results of one formula can fill beyond the cells that are known. */
const room = { rows: 200, columns: 20 };

const areaOf = (sheet: number, { top, left, bottom, right }: CellRange) => ({
  ...{ sheet, row: top, column: left },
  ...{ width: right - left + 1, height: bottom - top + 1 },
});

function dress(model: SheetModel, sheet: number, range: CellRange, look: object) {
  const area = areaOf(sheet, range);
  const set = (path: string, value: string) => model.updateRangeStyle(area, path, value);
  for (const [name, value] of Object.entries(look) as [keyof CellLook, unknown][]) {
    if (value === undefined) continue;
    if (name === 'format') set('num_fmt', value === null ? 'general' : String(value));
    if (name === 'bold') set('font.b', String(value === true));
    if (name === 'italic') set('font.i', String(value === true));
    if (name === 'align') set('alignment.horizontal', value === null ? 'general' : String(value));
  }
}

/** Something typed, and as words if it can not be read as anything else. */
function enter(model: SheetModel, sheet: number, { row, column }: Spot, text: string) {
  try {
    model.setUserInput(sheet, row, column, text);
  } catch {
    model.setUserInput(sheet, row, column, `'${text}`);
  }
}

/** Calculates sheets. It remembers the last one, so that one change after another is quick. */
export class Calculator {
  private now?: { sheet: Sheet; model: SheetModel };

  constructor(
    private readonly Model: SheetEngine,
    private readonly zone = 'UTC',
  ) {}

  /** Gives back the memory it used. It can go on after that. */
  close() {
    this.now?.model.free();
    delete this.now;
  }

  calculate(sheet: Sheet): Sheet {
    return this.change(sheet, []);
  }

  /** What formulas such as "=SUM(B2:B9)" show in a tab. Nothing in the sheet changes. */
  ask(sheet: Sheet, tabId: string, formulas: string[]): string[] {
    const at = sheet.tabs.findIndex(({ id }) => id === tabId);
    if (at === -1) return [];
    if (this.now?.sheet !== sheet) this.now = { sheet, model: this.build(sheet) };
    const { model } = this.now;
    // Below all that a sheet can have.
    const row = mostRows + 10;
    const shown = formulas.map((formula) => {
      model.setUserInput(at, row, 1, formula);
      const { texts } = model.getCellsBlock(at, row, 1, 1, 1);
      model.rangeClearAll(at, row, 1, row, 1);
      return texts[0]?.text ?? '';
    });
    return shown;
  }

  change(sheet: Sheet, changes: SheetChange[]): Sheet {
    const model = this.now?.sheet === sheet ? this.now.model : this.build(sheet);
    delete this.now;
    try {
      const tabs = sheet.tabs.map((tab) => ({ ...tab }));
      const ends = tabs.map((tab) => {
        const all = Object.keys(tab.cells).map((name) => spotOf(name)!);
        return {
          bottom: all.reduce((most, { row }) => Math.max(most, row), 1),
          right: all.reduce((most, { column }) => Math.max(most, column), 1),
        };
      });
      const reach = (at: number, { bottom, right }: Pick<CellRange, 'bottom' | 'right'>) => {
        ends[at] = {
          bottom: Math.max(ends[at]!.bottom, bottom),
          right: Math.max(ends[at]!.right, right),
        };
      };
      const grow = (at: number, by: Pick<CellRange, 'bottom' | 'right'>) =>
        reach(at, { bottom: ends[at]!.bottom + by.bottom, right: ends[at]!.right + by.right });
      model.pauseEvaluation();
      for (const change of changes) this.make(model, tabs, change, reach, grow);
      model.resumeEvaluation();
      model.evaluate();
      const made = {
        tabs: tabs.map((tab, at) => ({ ...tab, cells: cellsOf(model, at, ends[at]!) })),
      };
      this.now = { sheet: made, model };
      return made;
    } catch (error) {
      model.free();
      throw error;
    }
  }

  private build({ tabs }: Sheet): SheetModel {
    this.now?.model.free();
    const model = new this.Model('sheet', 'en', this.zone, 'en');
    model.pauseEvaluation();
    // All names are there before a formula that uses one.
    for (const [at, { name }] of tabs.entries()) {
      if (at > 0) model.newSheet();
      model.renameSheet(at, name);
    }
    for (const [at, { cells }] of tabs.entries()) {
      for (const [name, { in: typed, look }] of Object.entries(cells)) {
        const spot = spotOf(name);
        if (!spot) continue;
        if (typed !== undefined) enter(model, at, spot, typed);
        if (look) dress(model, at, around(spot, spot), look);
      }
    }
    model.resumeEvaluation();
    return model;
  }

  private make(
    model: SheetModel,
    tabs: SheetTab[],
    change: SheetChange,
    reach: (at: number, to: Pick<CellRange, 'bottom' | 'right'>) => void,
    grow: (at: number, by: Pick<CellRange, 'bottom' | 'right'>) => void,
  ) {
    const at = tabs.findIndex(({ id }) => id === change.tabId);
    const tab = tabs[at];
    if (!tab) return;
    switch (change.do) {
      case 'enter':
        for (const [name, text] of Object.entries(change.cells)) {
          const spot = spotOf(name);
          if (!spot) continue;
          if (text === '')
            model.rangeClearContents(at, spot.row, spot.column, spot.row, spot.column);
          else enter(model, at, spot, text);
          reach(at, { bottom: spot.row, right: spot.column });
        }
        return;
      case 'look': {
        const range = rangeOf(change.cells);
        if (!range) return;
        dress(model, at, range, change.look);
        reach(at, range);
        return;
      }
      case 'copy': {
        const [from, to] = [rangeOf(change.cells), rangeOf(change.to)];
        const target = tabs.findIndex(({ id }) => id === (change.toTabId ?? change.tabId));
        if (!from || !to || target === -1) return;
        const [high, wide] = [from.bottom - from.top + 1, from.right - from.left + 1];
        model.setSelectedSheet(at);
        model.setSelectedCell(from.top, from.left);
        model.setSelectedRange(from.top, from.left, from.bottom, from.right);
        const { data, range } = model.copyToClipboard();
        // As often as it fits in the target, and at least once.
        for (let row = to.top; row === to.top || row + high - 1 <= to.bottom; row += high) {
          for (let left = to.left; left === to.left || left + wide - 1 <= to.right; left += wide) {
            if (row + high - 1 > mostRows || left + wide - 1 > mostColumns) break;
            model.setSelectedSheet(target);
            model.setSelectedCell(row, left);
            model.setSelectedRange(row, left, row, left);
            model.pasteFromClipboard(at, range, data as never, false);
            reach(target, { bottom: row + high - 1, right: left + wide - 1 });
          }
        }
        return;
      }
      case 'width':
        tab.widths = { ...tab.widths, [change.column]: change.width };
        return;
      default: {
        const { do: act, what, count } = change;
        if (act === 'insert') {
          if (what === 'rows') model.insertRows(at, change.at, count);
          else model.insertColumns(at, change.at, count);
          grow(at, what === 'rows' ? { bottom: count, right: 0 } : { bottom: 0, right: count });
        } else if (what === 'rows') model.deleteRows(at, change.at, count);
        else model.deleteColumns(at, change.at, count);
        if (tab.parts) {
          tab.parts = tab.parts.map((part) => {
            const range = rangeOf(part.cells);
            const next = range && moved(range, change);
            return { ...part, cells: next ? rangeName(next) : '' };
          });
        }
        if (tab.widths && what === 'columns') {
          tab.widths = Object.fromEntries(
            Object.entries(tab.widths).flatMap(([name, width]) => {
              const column = columnNumber(name);
              const next = moved({ top: 1, bottom: 1, left: column, right: column }, change);
              return next ? [[columnName(next.left), width]] : [];
            }),
          );
        }
      }
    }
  }
}

function lookIn({
  num_fmt: format,
  font,
  alignment,
}: ReturnType<SheetModel['getCellsBlock']>['styles'][number]['style']): CellLook | undefined {
  const align = alignment?.horizontal ?? '';
  const look: CellLook = {
    ...(format.toLowerCase() !== 'general' && { format }),
    ...(font.b && { bold: true }),
    ...(font.i && { italic: true }),
    ...(aligns.includes(align) && { align: align as NonNullable<CellLook['align']> }),
  };
  return Object.keys(look).length > 0 ? look : undefined;
}

function cellsOf(
  model: SheetModel,
  sheet: number,
  end: Pick<CellRange, 'bottom' | 'right'>,
): Record<string, SheetCell> {
  const height = Math.min(mostRows, end.bottom + room.rows);
  const width = Math.min(mostColumns, end.right + room.columns);
  const { styles, style_indices: which, texts } = model.getCellsBlock(sheet, 1, 1, width, height);
  const looks = styles.map(({ style }) => lookIn(style));
  const cells: Record<string, SheetCell> = {};
  const shown = new Map(texts.map((one) => [(one.row - 1) * width + one.column - 1, one]));
  /** What another formula fills in is not typed there. */
  const filled = new Set<number>();
  for (const [at, index] of which.entries()) {
    const look = looks[index];
    const there = shown.get(at);
    if (!look && !there) continue;
    const spot = { row: Math.floor(at / width) + 1, column: (at % width) + 1 };
    const cell: SheetCell = {};
    if (there) {
      const typed = model.getCellContent(sheet, spot.row, spot.column);
      const is = kinds[there.cell_type];
      if (typed !== '') cell.in = typed;
      if (there.text !== typed) cell.out = there.text;
      if (is) cell.is = is;
      if (typed.startsWith('=')) {
        const fills = model.getCellArrayStructure(sheet, spot.row, spot.column);
        if (typeof fills === 'object' && 'DynamicAnchor' in fills) {
          const [wide, high] = fills.DynamicAnchor;
          for (let n = 1; n < wide * high; n++) {
            filled.add(at + Math.floor(n / wide) * width + (n % wide));
          }
        }
      } else if (filled.has(at)) {
        delete cell.in;
        cell.out = there.text;
      }
    }
    if (look) cell.look = look;
    if (Object.keys(cell).length > 0) cells[cellName(spot)] = cell;
  }
  return cells;
}
