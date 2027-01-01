/** Works out sheets, in the browser and on the server alike. */
import {
  around,
  cellName,
  type CellLook,
  type CellRange,
  type CellsRef,
  columnName,
  columnNumber,
  isDate,
  meet,
  mostColumns,
  mostRows,
  moved,
  rangeName,
  rangeOf,
  shifted,
  type Sheet,
  type SheetCell,
  type SheetChange,
  type SheetChart,
  type SheetTab,
  shownIn,
  type Spot,
  spotOf,
  spotsIn,
  tabNameFor,
} from './sheets.js';

/** What is used here of IronCalc, which calculates. */
interface Area {
  sheet: number;
  row: number;
  column: number;
  width: number;
  height: number;
}
type Side = { style: string } | undefined;
export interface SheetModel {
  setUserInput(sheet: number, row: number, column: number, input: string): void;
  getCellContent(sheet: number, row: number, column: number): string;
  updateRangeStyle(range: Area, path: string, value: string): void;
  setAreaWithBorder(
    range: Area,
    border: { item: { style: string; color: string }; type: string },
  ): void;
  autoFillRows(range: Area, toRow: number): void;
  autoFillColumns(range: Area, toColumn: number): void;
  newDefinedName(name: { name: string; formula: string; scope?: number | null }): void;
  deleteSheet(sheet: number): void;
  moveSheet(sheet: number, at: number): void;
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
        font: {
          b?: boolean;
          i?: boolean;
          u?: boolean;
          strike?: boolean;
          sz: number;
          color?: unknown;
        };
        fill?: { color?: unknown };
        border?: { top?: Side; right?: Side; bottom?: Side; left?: Side };
        alignment?: { horizontal?: string; wrap_text?: boolean };
      };
    }[];
    style_indices: number[];
    texts: { row: number; column: number; text: string; color?: string; cell_type: number }[];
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

/** A number in a text has no format. */
const bare = (name: string) => `=""&${name}`;

/** What formulas show, out of the way of all that a sheet can have. */
function asked(model: SheetModel, sheet: number, formulas: string[]): string[] {
  if (formulas.length === 0) return [];
  const [row, column] = [mostRows + 10, mostColumns + 10];
  const last = row + formulas.length - 1;
  model.pauseEvaluation();
  for (const [at, formula] of formulas.entries()) {
    model.setUserInput(sheet, row + at, column, formula);
  }
  model.resumeEvaluation();
  model.evaluate();
  const shown = formulas.map(() => '');
  for (const one of model.getCellsBlock(sheet, row, column, 1, formulas.length).texts) {
    shown[one.row - row] = one.text;
  }
  model.pauseEvaluation();
  model.rangeClearAll(sheet, row, column, last, column);
  model.resumeEvaluation();
  return shown;
}

const areaOf = (sheet: number, { top, left, bottom, right }: CellRange) => ({
  ...{ sheet, row: top, column: left },
  ...{ width: right - left + 1, height: bottom - top + 1 },
});

/** Sizes are kept this much larger, so that the usual one of the engine is told apart. */
const sized = 1000;
const usualSize = 12;
const sides = { t: 'Top', r: 'Right', b: 'Bottom', l: 'Left' } as const;
const border = (type: string, thick = false) => ({
  ...{ item: { style: thick ? 'medium' : 'thin', color: '#000000' }, type },
});

function dress(model: SheetModel, sheet: number, range: CellRange, look: object) {
  const area = areaOf(sheet, range);
  const set = (path: string, value: string) => model.updateRangeStyle(area, path, value);
  for (const [name, value] of Object.entries(look) as [keyof CellLook, unknown][]) {
    if (value === undefined) continue;
    const isOn = String(value === true);
    if (name === 'format') set('num_fmt', value === null ? 'general' : String(value));
    if (name === 'bold') set('font.b', isOn);
    if (name === 'italic') set('font.i', isOn);
    if (name === 'underline') set('font.u', isOn);
    if (name === 'strike') set('font.strike', isOn);
    if (name === 'wrap') set('alignment.wrap_text', isOn);
    if (name === 'size')
      set('font.size', String(value === null ? usualSize : Number(value) + sized));
    if (name === 'color') set('font.color', value === null ? '' : String(value));
    if (name === 'fill') set('fill.color', value === null ? '' : String(value));
    if (name === 'align') set('alignment.horizontal', value === null ? 'general' : String(value));
    if (name === 'lines') {
      // One cell after the other, as a side of a range is only its edge.
      for (const spot of value ? spotsIn(range) : []) {
        for (const letter of String(value)) {
          const side = sides[letter.toLowerCase() as keyof typeof sides];
          const one = areaOf(sheet, around(spot, spot));
          if (side) model.setAreaWithBorder(one, border(side, letter !== letter.toLowerCase()));
        }
      }
    }
  }
}

/** Cells that look the same, as few and large ranges. */
function dressed(cells: SheetTab['cells']): { range: CellRange; look: CellLook }[] {
  const columns = new Map<string, { look: CellLook; rows: number[]; column: number }>();
  for (const [name, { look }] of Object.entries(cells)) {
    const spot = look && spotOf(name);
    if (!spot) continue;
    const key = `${spot.column} ${JSON.stringify(look)}`;
    const there = columns.get(key);
    if (there) there.rows.push(spot.row);
    else columns.set(key, { look, rows: [spot.row], column: spot.column });
  }
  const open = new Map<string, { range: CellRange; look: CellLook }>();
  const done = new Set<{ range: CellRange; look: CellLook }>();
  for (const { look, rows, column } of [...columns.values()].sort((a, b) => a.column - b.column)) {
    rows.sort((a, b) => a - b);
    for (let from = 0; from < rows.length;) {
      let to = from;
      while (rows[to + 1] === rows[to]! + 1) to++;
      const [top, bottom] = [rows[from]!, rows[to]!];
      const key = `${top}:${bottom} ${JSON.stringify(look)}`;
      const beside = open.get(key);
      if (beside?.range.right === column - 1) beside.range.right = column;
      else {
        const one = { range: { top, bottom, left: column, right: column }, look };
        open.set(key, one);
        done.add(one);
      }
      from = to + 1;
    }
  }
  return [...done];
}

/** A day as it is written in this format, such as "31/01/2027", as the engine can read it. */
function dayTyped(text: string, format: string | undefined): string {
  if (!format || !isDate(format) || !/^[^a-z]*d/i.test(format)) return text;
  const [, day, month, year, rest = ''] =
    /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(\s.*)?$/.exec(text) ?? [];
  if (!day || !month || !year) return text;
  return `${year.padStart(4, '20')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}${rest}`;
}

/** Something typed, and as words if it can not be read as anything else. */
function enter(model: SheetModel, sheet: number, { row, column }: Spot, text: string) {
  try {
    model.setUserInput(sheet, row, column, text);
  } catch {
    model.setUserInput(sheet, row, column, `'${text}`);
  }
}

function fill(model: SheetModel, sheet: number, cells: SheetTab['cells']) {
  for (const [name, { in: typed }] of Object.entries(cells)) {
    const spot = spotOf(name);
    if (spot && typed !== undefined) enter(model, sheet, spot, typed);
  }
  for (const { range, look } of dressed(cells)) dress(model, sheet, range, look);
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
    if (this.now?.sheet !== sheet) {
      const model = this.build(sheet);
      this.now = { sheet, model };
    }
    return asked(this.now.model, at, formulas);
  }

  /** All numbers in these cells as they are, without the look they have. */
  values(sheet: Sheet, tabId: string, names: string[]): (number | undefined)[] {
    const cells = sheet.tabs.find(({ id }) => id === tabId)?.cells ?? {};
    return this.ask(sheet, tabId, names.map(bare)).map((text, at) =>
      cells[names[at]!]?.is === 'number' && text !== '' ? Number(text) : undefined,
    );
  }

  /** The cells that one formula fills, such as "B2:B9", by the cell it is in. */
  filling(sheet: Sheet, tabId: string): Map<string, string> {
    const at = sheet.tabs.findIndex(({ id }) => id === tabId);
    const found = new Map<string, string>();
    this.ask(sheet, tabId, []);
    for (const [name, cell] of Object.entries(sheet.tabs[at]?.cells ?? {})) {
      if (!cell.in?.startsWith('=')) continue;
      const { row, column } = spotOf(name)!;
      const fills = this.now!.model.getCellArrayStructure(at, row, column);
      if (typeof fills !== 'object' || !('DynamicAnchor' in fills)) continue;
      const [wide, high] = fills.DynamicAnchor;
      const end = { row: row + high - 1, column: column + wide - 1 };
      found.set(name, `${name}:${cellName(end)}`);
    }
    return found;
  }

  change(sheet: Sheet, changes: SheetChange[]): Sheet {
    const model = this.now?.sheet === sheet ? this.now.model : this.build(sheet);
    delete this.now;
    try {
      const doing = new Changing(
        model,
        sheet.tabs.map((tab) => ({ ...tab })),
      );
      model.pauseEvaluation();
      for (const change of changes) doing.make(change);
      model.resumeEvaluation();
      model.evaluate();
      const tabs = doing.tabs.map((tab, at) => ({
        ...tab,
        cells: cellsOf(model, at, doing.ends.get(tab.id)!),
      }));
      const ids = tabs.map(({ id }) => id);
      const names = sheet.names?.filter(({ tabId }) => !tabId || ids.includes(tabId));
      const made: Sheet = {
        tabs: withCharts(model, tabs),
        ...(names?.length && { names }),
      };
      this.now = { sheet: made, model };
      return made;
    } catch (error) {
      model.free();
      throw error;
    }
  }

  private build({ tabs, names = [] }: Sheet): SheetModel {
    this.now?.model.free();
    const model = new this.Model('sheet', 'en', this.zone, 'en');
    model.pauseEvaluation();
    // All names are there before a formula that uses one.
    for (const [at, { name }] of tabs.entries()) {
      if (at > 0) model.newSheet();
      model.renameSheet(at, name);
    }
    for (const { name, formula, tabId } of names) {
      const scope = tabId ? tabs.findIndex(({ id }) => id === tabId) : null;
      try {
        if (scope !== -1) model.newDefinedName({ name, formula, scope });
      } catch {
        // A formula that uses it says so.
      }
    }
    for (const [at, { cells }] of tabs.entries()) fill(model, at, cells);
    model.resumeEvaluation();
    return model;
  }
}

type Ends = Pick<CellRange, 'bottom' | 'right'>;

/** Makes changes in the engine, and in what it does not know: widths, charts and so on. */
class Changing {
  /** How far each tab goes. */
  readonly ends = new Map<string, Ends>();

  constructor(
    private readonly model: SheetModel,
    public tabs: SheetTab[],
  ) {
    for (const { id, cells } of tabs) {
      const end = { bottom: 1, right: 1 };
      for (const name of Object.keys(cells)) {
        const { row, column } = spotOf(name)!;
        end.bottom = Math.max(end.bottom, row);
        end.right = Math.max(end.right, column);
      }
      this.ends.set(id, end);
    }
  }

  private reach({ id }: SheetTab, { bottom, right }: Ends) {
    const now = this.ends.get(id)!;
    now.bottom = Math.max(now.bottom, bottom);
    now.right = Math.max(now.right, right);
  }

  make(change: SheetChange) {
    const { model } = this;
    if (change.do === 'add-tab') {
      if (this.tabs.some(({ id }) => id === change.tabId)) return;
      const name = this.freeName(change.name);
      model.newSheet();
      model.renameSheet(this.tabs.length, name);
      this.tabs.push({ id: change.tabId, name, cells: {} });
      this.ends.set(change.tabId, { bottom: 1, right: 1 });
      return;
    }
    const at = this.tabs.findIndex(({ id }) => id === change.tabId);
    const tab = this.tabs[at];
    if (!tab) return;
    switch (change.do) {
      case 'rename-tab': {
        tab.name = this.freeName(change.name, tab);
        model.renameSheet(at, tab.name);
        return;
      }
      case 'delete-tab':
        if (this.tabs.length === 1) return;
        model.deleteSheet(at);
        this.tabs.splice(at, 1);
        this.charts(tab.id, () => undefined);
        return;
      case 'move-tab': {
        const to = Math.max(0, Math.min(this.tabs.length - 1, change.at));
        model.moveSheet(at, to);
        this.tabs.splice(at, 1);
        this.tabs.splice(to, 0, tab);
        return;
      }
      case 'enter':
        for (const [name, text] of Object.entries(change.cells)) {
          const spot = spotOf(name);
          if (!spot) continue;
          if (text === '') {
            model.rangeClearContents(at, spot.row, spot.column, spot.row, spot.column);
          } else enter(model, at, spot, dayTyped(text, tab.cells[name]?.look?.format));
          this.reach(tab, { bottom: spot.row, right: spot.column });
        }
        return;
      case 'look':
      case 'lines': {
        const range = rangeOf(change.cells);
        if (!range) return;
        if (change.do === 'look') dress(model, at, range, change.look);
        else {
          const { which, thick } = change;
          const type = `${which[0]!.toUpperCase()}${which.slice(1)}`;
          model.setAreaWithBorder(areaOf(at, range), border(type, thick));
        }
        this.reach(tab, { bottom: range.bottom + 1, right: range.right + 1 });
        return;
      }
      case 'copy': {
        const [from, to] = [rangeOf(change.cells), rangeOf(change.to)];
        const target = this.tabs.findIndex(({ id }) => id === (change.toTabId ?? change.tabId));
        if (from && to && target !== -1) this.copy(at, from, target, to);
        return;
      }
      case 'fill': {
        const [from, to] = [rangeOf(change.cells), rangeOf(change.to)];
        if (!from || !to) return;
        const area = areaOf(at, from);
        if (to.bottom > from.bottom) model.autoFillRows(area, to.bottom);
        else if (to.top < from.top) model.autoFillRows(area, to.top);
        else if (to.right > from.right) model.autoFillColumns(area, to.right);
        else if (to.left < from.left) model.autoFillColumns(area, to.left);
        this.reach(tab, to);
        return;
      }
      case 'sort':
        this.sort(at, change);
        return;
      case 'width':
        tab.widths = { ...tab.widths, [change.column]: change.width };
        return;
      case 'height': {
        const { [String(change.row)]: _, ...rest } = tab.heights ?? {};
        tab.heights =
          change.height === null ? rest : { ...rest, [String(change.row)]: change.height };
        return;
      }
      case 'merge':
      case 'unmerge': {
        const range = rangeOf(change.cells);
        if (!range) return;
        const others = (tab.merges ?? []).filter((name) => !meet(rangeOf(name)!, range));
        tab.merges = others;
        if (change.do === 'unmerge' || rangeName(range) === cellName(cornerOf(range))) return;
        // What is hidden by it would still count in sums.
        const { top, left, bottom, right } = range;
        if (right > left) model.rangeClearContents(at, top, left + 1, top, right);
        if (bottom > top) model.rangeClearContents(at, top + 1, left, bottom, right);
        tab.merges = [...others, rangeName(range)];
        return;
      }
      case 'freeze':
        tab.frozen = { rows: change.rows, columns: change.columns };
        return;
      case 'chart': {
        const { data: _, ...chart } = change.chart;
        const all = tab.charts ?? [];
        tab.charts = all.some(({ id }) => id === chart.id)
          ? all.map((one) => (one.id === chart.id ? chart : one))
          : [...all, chart];
        return;
      }
      case 'delete-chart':
        tab.charts = (tab.charts ?? []).filter(({ id }) => id !== change.chartId);
        return;
      default:
        this.shift(at, tab, change);
    }
  }

  private freeName(wanted: string, own?: SheetTab) {
    return tabNameFor(
      wanted,
      this.tabs.filter((tab) => tab !== own).map(({ name }) => name),
    );
  }

  private copy(at: number, from: CellRange, target: number, to: CellRange) {
    const { model } = this;
    const [high, wide] = [from.bottom - from.top + 1, from.right - from.left + 1];
    const { data, range } = this.taken(at, from);
    // As often as it fits in the target, and at least once.
    for (let row = to.top; row === to.top || row + high - 1 <= to.bottom; row += high) {
      for (let left = to.left; left === to.left || left + wide - 1 <= to.right; left += wide) {
        if (row + high - 1 > mostRows || left + wide - 1 > mostColumns) break;
        this.put(target, { row, column: left }, at, range, data);
        this.reach(this.tabs[target]!, { bottom: row + high - 1, right: left + wide - 1 });
      }
    }
    model.setSelectedSheet(0);
  }

  private taken(at: number, { top, left, bottom, right }: CellRange) {
    this.model.setSelectedSheet(at);
    this.model.setSelectedCell(top, left);
    this.model.setSelectedRange(top, left, bottom, right);
    return this.model.copyToClipboard();
  }

  private put(
    target: number,
    { row, column }: Spot,
    from: number,
    range: [number, number, number, number],
    data: unknown,
  ) {
    this.model.setSelectedSheet(target);
    this.model.setSelectedCell(row, column);
    this.model.setSelectedRange(row, column, row, column);
    this.model.pasteFromClipboard(from, range, data as never, false);
  }

  private sort(at: number, change: Extract<SheetChange, { do: 'sort' }>) {
    const { model } = this;
    const range = rangeOf(change.cells);
    const column = columnNumber(change.column);
    if (!range || this.tabs[at]!.merges?.some((name) => meet(rangeOf(name)!, range))) return;
    const rows = Array.from({ length: range.bottom - range.top + 1 }, (_, n) => range.top + n);
    // The values that count are those after the changes before this one.
    model.resumeEvaluation();
    model.evaluate();
    const block = model.getCellsBlock(at, range.top, column, 1, rows.length);
    const types = new Map(block.texts.map(({ row, cell_type }) => [row, cell_type]));
    const names = rows.map((row) => cellName({ row, column }));
    const texts = asked(model, at, names.map(bare));
    const rank = { 1: 0, 2: 1, 4: 2, 16: 3 } as Record<number, number>;
    const keys = rows.map((row, n) => {
      const type = types.get(row);
      const text = texts[n]!;
      const isEmpty = type === undefined || (type !== 16 && text === '');
      return { row, text, value: Number(text), rank: isEmpty ? 9 : (rank[type] ?? 1) };
    });
    const words = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
    const order = [...keys].sort((a, b) => {
      // Empty ones are last, whichever way it goes.
      if (a.rank === 9 || b.rank === 9) return a.rank - b.rank || a.row - b.row;
      const by =
        a.rank - b.rank || (a.rank === 0 ? a.value - b.value : words.compare(a.text, b.text));
      return (change.down ? -by : by) || a.row - b.row;
    });
    const before = cellsOf(model, at, range);
    const after: SheetTab['cells'] = {};
    for (const [n, { row: from }] of order.entries()) {
      const to = rows[n]!;
      for (let column = range.left; column <= range.right; column++) {
        const cell = before[cellName({ row: from, column })];
        if (!cell) continue;
        // What another formula fills in comes by itself.
        const { in: typed, look } = cell;
        after[cellName({ row: to, column })] = {
          ...(typed !== undefined && { in: shifted(typed, to - from, 0) }),
          ...(look && { look }),
        };
      }
    }
    model.pauseEvaluation();
    model.rangeClearAll(at, range.top, range.left, range.bottom, range.right);
    fill(model, at, after);
  }

  /** Changes where the charts of all tabs look in one of them. Nothing takes that away. */
  private charts(tabId: string, next: (range: CellRange) => CellRange | undefined) {
    const ref = <T extends CellsRef | undefined>(one: T): T | undefined => {
      if (one?.tabId !== tabId) return one;
      const range = rangeOf(one.cells);
      const now = range && next(range);
      return now && { ...one, cells: rangeName(now) };
    };
    for (const tab of this.tabs) {
      if (!tab.charts) continue;
      tab.charts = tab.charts.flatMap((chart): SheetChart[] => {
        const { labels, series, ...rest } = chart;
        const left = series.flatMap(({ name, values }) => {
          const [nextName, nextValues] = [ref(name), ref(values)];
          return nextValues ? [{ ...(nextName && { name: nextName }), values: nextValues }] : [];
        });
        const nextLabels = ref(labels);
        return left.length > 0
          ? [{ ...rest, ...(nextLabels && { labels: nextLabels }), series: left }]
          : [];
      });
    }
  }

  private shift(
    at: number,
    tab: SheetTab,
    change: Extract<SheetChange, { do: 'insert' | 'delete' }>,
  ) {
    const { model } = this;
    const { do: act, what, count } = change;
    if (act === 'insert') {
      if (what === 'rows') model.insertRows(at, change.at, count);
      else model.insertColumns(at, change.at, count);
      const { bottom, right } = this.ends.get(tab.id)!;
      this.reach(
        tab,
        what === 'rows' ? { bottom: bottom + count, right } : { bottom, right: right + count },
      );
    } else if (what === 'rows') model.deleteRows(at, change.at, count);
    else model.deleteColumns(at, change.at, count);

    const next = (name: string) => {
      const range = rangeOf(name);
      const now = range && moved(range, change);
      return now ? rangeName(now) : '';
    };
    if (tab.parts) tab.parts = tab.parts.map((part) => ({ ...part, cells: next(part.cells) }));
    if (tab.merges) {
      tab.merges = tab.merges.map(next).filter((name) => name.includes(':'));
    }
    this.charts(tab.id, (range) => moved(range, change));
    if (tab.charts) {
      tab.charts = tab.charts.map((chart) => ({ ...chart, at: next(chart.at) || chart.at }));
    }
    const sizes = what === 'rows' ? 'heights' : 'widths';
    if (tab[sizes]) {
      tab[sizes] = Object.fromEntries(
        Object.entries(tab[sizes]).flatMap(([name, size]) => {
          const place = what === 'rows' ? Number(name) : columnNumber(name);
          const now = moved({ top: place, bottom: place, left: place, right: place }, change);
          if (!now) return [];
          return [[what === 'rows' ? String(now.top) : columnName(now.left), size]];
        }),
      );
    }
  }
}

const cornerOf = ({ top, left }: CellRange): Spot => ({ row: top, column: left });

/** With what the charts show now. */
function withCharts(model: SheetModel, tabs: SheetTab[]): SheetTab[] {
  const all = tabs.flatMap(({ charts }) => charts ?? []);
  if (all.length === 0) return tabs;
  /** The names of cells in each tab whose numbers are needed. */
  const needed = new Map<string, Map<string, number | undefined>>();
  const spotsOf = ({ cells }: CellsRef) => {
    const range = rangeOf(cells);
    return range ? [...spotsIn(range)].slice(0, mostPoints).map(cellName) : [];
  };
  for (const { series } of all) {
    for (const { values } of series) {
      const names = needed.get(values.tabId) ?? new Map<string, undefined>();
      for (const name of spotsOf(values)) names.set(name, undefined);
      needed.set(values.tabId, names);
    }
  }
  for (const [at, { id, cells }] of tabs.entries()) {
    const names = needed.get(id);
    if (!names) continue;
    const some = [...names.keys()].filter((name) => cells[name]?.is === 'number');
    for (const [n, text] of asked(model, at, some.map(bare)).entries()) {
      names.set(some[n]!, Number(text));
    }
  }
  const shown = (ref: CellsRef | undefined) => {
    const cells = tabs.find(({ id }) => id === ref?.tabId)?.cells;
    return ref && cells ? spotsOf(ref).map((name) => shownIn(cells[name])) : undefined;
  };
  return tabs.map((tab) => ({
    ...tab,
    ...(tab.charts && {
      charts: tab.charts.map((chart) => {
        const series = chart.series.map(({ name, values }) => ({
          name: shown(name)?.filter(Boolean).join(' ') ?? '',
          values: spotsOf(values).map((one) => needed.get(values.tabId)?.get(one) ?? 0),
        }));
        const count = Math.max(...series.map(({ values }) => values.length));
        const labels = shown(chart.labels);
        return {
          ...chart,
          data: {
            labels: Array.from({ length: count }, (_, at) => labels?.[at] ?? String(at + 1)),
            series,
          },
        };
      }),
    }),
  }));
}
const mostPoints = 1000;

const colour = (value: unknown) =>
  typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;

function lookIn({
  num_fmt: format,
  font,
  fill,
  border = {},
  alignment,
}: ReturnType<SheetModel['getCellsBlock']>['styles'][number]['style']): CellLook | undefined {
  const align = alignment?.horizontal ?? '';
  const color = colour(font.color);
  const back = colour(fill?.color);
  const lines = (['top', 'right', 'bottom', 'left'] as const)
    .map((side) => {
      const style = border[side]?.style;
      const letter = side[0]!;
      return !style ? '' : style === 'thin' ? letter : letter.toUpperCase();
    })
    .join('');
  const look: CellLook = {
    ...(format.toLowerCase() !== 'general' && { format }),
    ...(font.b && { bold: true }),
    ...(font.i && { italic: true }),
    ...(font.u && { underline: true }),
    ...(font.strike && { strike: true }),
    ...(font.sz > sized && { size: font.sz - sized }),
    ...(color && { color }),
    ...(back && { fill: back }),
    ...(aligns.includes(align) && { align: align as NonNullable<CellLook['align']> }),
    ...(alignment?.wrap_text && { wrap: true }),
    ...(lines && { lines }),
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
  /** Days that were typed. They are kept as numbers, as 01/02 can be two days. */
  const days: string[] = [];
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
      if (there.color && is === 'number') cell.tone = there.color;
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
    if (Object.keys(cell).length === 0) continue;
    const name = cellName(spot);
    cells[name] = cell;
    if (cell.in && cell.is === 'number' && isDate(look?.format) && !cell.in.startsWith('=')) {
      days.push(name);
    }
  }
  for (const [at, value] of asked(model, sheet, days.map(bare)).entries()) {
    const cell = cells[days[at]!]!;
    cell.out ??= cell.in!;
    cell.in = value;
  }
  return cells;
}
