import {
  type Artefact,
  around,
  blockAround,
  cellName,
  type CellLook,
  chartFrom,
  columnName,
  type CommentThread,
  hasHead,
  isDate,
  meet,
  mostColumns,
  mostRows,
  rangeName,
  rangeOf,
  type Sheet,
  type SheetChange,
  type SheetChart,
  type SheetTab,
  shownIn,
  type Spot,
  spotsIn,
  typedIn,
  usualChart,
  usualSize,
  usualWidth,
  withMerges,
  withoutTotals,
} from '@netrobot/api';
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Frame, type Page, useFrame } from './ArtefactFrame.js';
import type { Places } from './Comments.js';
import { SheetBrand } from './Branded.js';
import { Drop } from './Drop.js';
import { chosenRange, Grid, type Selection, sizeOf } from './Grid.js';
import { Icon } from './Icon.js';
import { calculator } from './sheet-engine.js';
import { fitRows, fitWidth } from './sheet-sizes.js';
import { words } from './words.js';

const start: Spot = { row: 1, column: 1 };
const alone = (spot: Spot): Selection => ({ anchor: spot, end: spot });

const sameCells = (a: Sheet, b: Sheet) => {
  const all = ({ tabs, ...rest }: Sheet) =>
    JSON.stringify([rest, tabs.map(({ parts: _, ...tab }) => tab)]);
  return all(a) === all(b);
};

/** A sum under the sheet needs no more than two decimals, or four digits if it is very small. */
const short = (shown: string) => {
  const value = Number(shown);
  if (!Number.isFinite(value)) return shown;
  return String(Number(Math.abs(value) < 1 ? value.toPrecision(4) : value.toFixed(2)));
};

/** Which cells are not as they were. */
function newCells(before: Sheet, after: Sheet): Record<string, string[]> {
  return Object.fromEntries(
    after.tabs.map((tab) => {
      const was = before.tabs.find(({ id }) => id === tab.id)?.cells ?? {};
      const names = new Set([...Object.keys(was), ...Object.keys(tab.cells)]);
      const isNew = (name: string) => {
        const [a, b] = [was[name], tab.cells[name]];
        return a?.in !== b?.in || JSON.stringify(a?.look) !== JSON.stringify(b?.look);
      };
      return [tab.id, [...names].filter(isNew)];
    }),
  );
}

/** The sheet with all that was done to it, to go back and forth in. */
function useSheet(first: Sheet) {
  const [sheet, setSheet] = useState(first);
  const [held, setHeld] = useState(false);
  const [marks, setMarks] = useState<Record<string, string[]>>({});
  const [past, setPast] = useState<{ before: Sheet[]; after: Sheet[] }>({ before: [], after: [] });
  const now = useRef(first);
  // Cells are calculated without it, so it is kept beside them.
  const [brand, setBrand] = useState(first.brand);
  const brandNow = useRef(brand);
  const [engine] = useState(calculator);
  useEffect(
    () => () => void engine.then((calculator) => calculator.close()).catch(() => undefined),
    [engine],
  );
  const put = useCallback((next: Sheet) => {
    now.current = next;
    setSheet(next);
  }, []);
  const step = useCallback(
    (next: Sheet) => {
      const before = now.current;
      setPast(({ before: all }) => ({ before: [...all.slice(-99), before], after: [] }));
      put(next);
    },
    [put],
  );
  /** Makes the changes and calculates. Says whether anything is different. */
  const change = async (
    changes: SheetChange[],
    then?: { tabId: string; also: (tab: SheetTab) => SheetChange[] },
  ): Promise<boolean> => {
    const calculator = await engine;
    const before = now.current;
    let next = calculator.change(before, changes);
    const more = then?.also(next.tabs.find(({ id }) => id === then.tabId) ?? next.tabs[0]!) ?? [];
    if (more.length > 0) next = calculator.change(next, more);
    if (sameCells(before, next)) return false;
    step(next);
    return true;
  };
  const go = (back: boolean): boolean => {
    const next = back ? past.before.at(-1) : past.after[0];
    if (!next) return false;
    const { before, after } = past;
    setPast(
      back
        ? { before: before.slice(0, -1), after: [now.current, ...after] }
        : { before: [...before, now.current], after: after.slice(1) },
    );
    put(next);
    return true;
  };
  const page = useMemo(
    (): Page => ({
      read: () => ({ ...now.current, ...(brandNow.current && { brand: brandNow.current }) }),
      show: (content, marks = []) => {
        const next = content as Sheet;
        brandNow.current = next.brand;
        setBrand(next.brand);
        setMarks(marks.length > 0 ? newCells(now.current, next) : {});
        if (sameCells(now.current, next)) put(next);
        else step(next);
      },
      hold: setHeld,
      toMarks: () => undefined,
    }),
    [put, step],
  );
  return { sheet, brand, marks, held, change, go, past, page, engine };
}

const currencies = ['€', '$', '£', '₹'];
/** What the number format is, for the list. */
function formatKind(format: string | undefined): string {
  if (!format) return 'general';
  const sign = currencies.find((one) => format.includes(one));
  if (sign) return sign;
  if (format.includes('%')) return 'percent';
  if (isDate(format)) return 'date';
  return /^#?,?#*0(\.0+)?$/.test(format) || /^#,##0(\.0+)?$/.test(format) ? 'number' : 'other';
}
const formats: Record<string, string | null> = {
  general: null,
  number: '#,##0.00',
  percent: '0.0%',
  date: 'yyyy-mm-dd',
  ...Object.fromEntries(currencies.map((sign) => [sign, `"${sign}"#,##0.00`])),
};

/** With one more digit after the point, or one less. */
export function withDecimals(format: string | undefined, more: boolean): string {
  const now = format ?? '0';
  return now.replace(/0(\.0*)?(?=[^0]*$)/, (_, point: string | undefined) => {
    const count = Math.max(0, Math.min(10, (point?.length ?? 1) - 1 + (more ? 1 : -1)));
    return count === 0 ? '0' : `0.${'0'.repeat(count)}`;
  });
}

/** Rows of cells, as programs put a table in the clipboard. */
export function rowsIn(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let isQuoted = false;
  for (let at = 0; at < text.length; at++) {
    const letter = text[at]!;
    if (isQuoted) {
      if (letter !== '"') cell += letter;
      else if (text[at + 1] === '"') {
        cell += '"';
        at++;
      } else isQuoted = false;
    } else if (letter === '"' && cell === '') isQuoted = true;
    else if (letter === '\t' || letter === '\n') {
      rows.at(-1)!.push(cell);
      cell = '';
      if (letter === '\n') rows.push([]);
    } else if (letter !== '\r') cell += letter;
  }
  rows.at(-1)!.push(cell);
  // A line end after the last row is not a row.
  if (rows.length > 1 && rows.at(-1)!.join('') === '') rows.pop();
  return rows;
}

const toText = (rows: string[][]) =>
  rows
    .map((row) =>
      row
        .map((cell) => (/["\t\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
        .join('\t'),
    )
    .join('\n');

/** The numbers right above a cell, or else those to its left. */
export function besideNumbers({ cells }: SheetTab, { row, column }: Spot): string | undefined {
  const isNumber = (spot: Spot) => cells[cellName(spot)]?.is === 'number';
  let top = row;
  while (top > 1 && isNumber({ row: top - 1, column })) top--;
  if (top < row) return rangeName(around({ row: top, column }, { row: row - 1, column }));
  let left = column;
  while (left > 1 && isNumber({ row, column: left - 1 })) left--;
  return left < column
    ? rangeName(around({ row, column: left }, { row, column: column - 1 }))
    : undefined;
}

/** Comments on cells. */
export function cellPlaces(props: {
  tabs: SheetTab[];
  tab: SheetTab;
  range: string;
  show(tabId: string, cells: string): void;
}): Places {
  const { tabs, tab, range, show } = props;
  const nameOf = (tabId: string | undefined, cells: string) => {
    const name = tabs.find(({ id }) => id === tabId)?.name;
    return tabs.length > 1 && name ? `${name}!${cells}` : cells;
  };
  return {
    next: { place: { tabId: tab.id, cells: range }, shown: nameOf(tab.id, range) },
    nameOf: ({ partId, tabId, cells }) =>
      cells === undefined && partId === undefined
        ? words.wholeArtefact.sheet
        : cells
          ? nameOf(tabId, cells)
          : undefined,
    show: ({ place }) => place.tabId && place.cells && show(place.tabId, place.cells),
    done: () => undefined,
  };
}

/** The cells that open comments are about, with a corner to open them. */
export const notedCells = (
  threads: Pick<CommentThread, 'id' | 'place' | 'resolved'>[] | undefined,
  tab: SheetTab,
  chosen: string | undefined,
  open: (threadId: string) => void,
) =>
  (threads ?? [])
    .filter(({ place, resolved }) => !resolved && place.tabId === tab.id && place.cells)
    .flatMap(({ id, place }) => [
      { cells: place.cells!, className: id === chosen ? 'noted-cells chosen' : 'noted-cells' },
      {
        cells: place.cells!,
        className: 'note-corner',
        label: words.comments,
        onPress: () => open(id),
      },
    ]);

const sizes = [9, 10, 11, 12, 14, 18, 24, 32];
const letterColours = ['#5b5f6a', '#2453d6', '#17693a', '#b3261e', '#b06a00', '#7a3ea8', '#ffffff'];
const fillColours = [
  ...['#e3eafd', '#dcf3e4', '#fff1cf', '#fde5e2', '#f1e4fa', '#ececf1'],
  ...['#2453d6', '#17693a', '#f2c94c', '#b3261e', '#7a3ea8', '#17181c'],
];

function Colours(props: {
  icon: 'letterColour' | 'fillColour';
  label: string;
  none: string;
  colours: string[];
  now: string | undefined;
  pick(colour: string | null): void;
}) {
  const { icon, label, none, colours, now, pick } = props;
  return (
    <Drop icon={icon} label={label} compact closes>
      <div className="colours">
        {colours.map((colour) => (
          <button
            key={colour}
            type="button"
            aria-label={colour}
            title={colour}
            aria-pressed={colour === now}
            style={{ background: colour }}
            onClick={() => pick(colour)}
          />
        ))}
      </div>
      <label className="own-colour">
        {words.ownColour}
        <input
          type="color"
          defaultValue={now ?? '#2453d6'}
          key={now}
          // It says every colour on the way. Only the last one is meant.
          onBlur={(event) => event.target.value !== (now ?? '#2453d6') && pick(event.target.value)}
        />
      </label>
      <button type="button" className="plain" onClick={() => pick(null)}>
        {none}
      </button>
    </Drop>
  );
}

function ChartTools(props: { chart: SheetChart; change(chart: SheetChart): void; remove(): void }) {
  const { chart, change, remove } = props;
  const [title, setTitle] = useState(chart.title);
  const keep = () => title !== chart.title && change({ ...chart, title });
  return (
    <>
      <select
        aria-label={words.chartType}
        value={chart.type}
        onChange={(event) => change({ ...chart, type: event.target.value as SheetChart['type'] })}
      >
        {(['bar', 'line', 'pie'] as const).map((one) => (
          <option key={one} value={one}>
            {words.chartTypes[one]}
          </option>
        ))}
      </select>
      <input
        aria-label={words.chartTitle}
        placeholder={words.chartTitle}
        value={title}
        maxLength={200}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={keep}
        onKeyDown={(event) => event.key === 'Enter' && keep()}
      />
      <button
        type="button"
        className="plain"
        aria-label={words.deleteChart}
        title={words.deleteChart}
        onClick={remove}
      >
        <Icon name="trash" />
      </button>
    </>
  );
}

/** The names of the tabs below the cells. Without changes, only if there are more than one. */
export function Tabs(props: {
  tabs: SheetTab[];
  open: string;
  choose(tabId: string): void;
  change?: (made: SheetChange) => void;
}) {
  const { tabs, open, choose, change } = props;
  const [naming, setNaming] = useState<string>();
  if (tabs.length < 2 && !change) return null;
  const at = tabs.findIndex(({ id }) => id === open);
  const tab = tabs[at];
  const called = (name: string) => {
    setNaming(undefined);
    if (tab && name.trim() && name !== tab.name) {
      change?.({ do: 'rename-tab', tabId: tab.id, name });
    }
  };
  return (
    <div className="sheet-tabs">
      <div role="tablist">
        {tabs.map(({ id, name }) =>
          naming === id ? (
            <input
              key={id}
              aria-label={words.tabName}
              defaultValue={name}
              maxLength={31}
              autoFocus
              onFocus={(event) => event.target.select()}
              onBlur={(event) => called(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                setNaming(undefined);
              }}
            />
          ) : (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={id === open}
              onClick={() => choose(id)}
              onDoubleClick={() => change && setNaming(id)}
            >
              {name}
            </button>
          ),
        )}
      </div>
      {change && tab && (
        <>
          <button
            type="button"
            className="plain"
            aria-label={words.addTab}
            title={words.addTab}
            onClick={() =>
              change({
                do: 'add-tab',
                tabId: crypto.randomUUID(),
                name: `Sheet${tabs.length + 1}`,
              })
            }
          >
            +
          </button>
          <Drop icon="dots" label={words.tabMenu(tab.name)} compact closes>
            <button type="button" className="plain" onClick={() => setNaming(tab.id)}>
              {words.renameTab}
            </button>
            {at > 0 && (
              <button
                type="button"
                className="plain"
                onClick={() => change({ do: 'move-tab', tabId: tab.id, at: at - 1 })}
              >
                {words.tabLeft}
              </button>
            )}
            {at < tabs.length - 1 && (
              <button
                type="button"
                className="plain"
                onClick={() => change({ do: 'move-tab', tabId: tab.id, at: at + 1 })}
              >
                {words.tabRight}
              </button>
            )}
            {tabs.length > 1 && (
              <button
                type="button"
                className="plain"
                onClick={() => change({ do: 'delete-tab', tabId: tab.id })}
              >
                {words.deleteTab}
              </button>
            )}
          </Drop>
        </>
      )}
    </div>
  );
}

export default function Sheets({ first, sheet: given }: { first: Artefact; sheet: Sheet }) {
  const { sheet, brand, marks, held: isLocked, change, go, past, page, engine } = useSheet(given);
  const frame = useFrame(first, page);
  const { attempt, changed } = frame;
  const held = frame.held || isLocked;
  const [tabId, setTabId] = useState(given.tabs[0]!.id);
  const tab = sheet.tabs.find(({ id }) => id === tabId) ?? sheet.tabs[0]!;
  const [selection, setSelection] = useState<Selection>(alone(start));
  /** What is being typed in the chosen cell. `moves` is that the arrows leave it. */
  const [draft, setDraft] = useState<{ text: string; moves: boolean }>();
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLInputElement>(null);
  /** The cells that were pressed for the formula, and where their name is in it. */
  const pointed = useRef<{ from: number; to: number; anchor: Spot }>(undefined);
  const copied = useRef<{ text: string; tabId: string; cells: string; isCut: boolean }>(undefined);
  const range = chosenRange(tab, selection);
  const isMany = range.top !== range.bottom || range.left !== range.right;
  const { anchor } = selection;
  const name = cellName(anchor);
  const cell = tab.cells[name];
  const look = cell?.look;
  const isFormula = draft?.text.startsWith('=') === true;

  // A cell that Netro changed comes in sight.
  const [shownMarks, setShownMarks] = useState(marks);
  if (shownMarks !== marks) {
    setShownMarks(marks);
    const marked = Object.entries(marks).find(([, cells]) => cells.length > 0);
    const spot = marked && rangeOf(marked[1][0]!);
    if (marked && spot) {
      setTabId(marked[0]);
      setSelection(alone({ row: spot.top, column: spot.left }));
    }
  }

  const works = useRef(false);
  const focus = () => {
    works.current = true;
    field.current?.focus({ preventScroll: true });
  };
  // Between cells that stay and cells that scroll, the field is another one.
  useLayoutEffect(() => {
    if (works.current && document.activeElement === document.body) {
      field.current?.focus({ preventScroll: true });
    }
  }, [selection]);

  const act = (changes: SheetChange[], then?: (tab: SheetTab) => SheetChange[]) => {
    // Typing goes on in the cells.
    if (document.activeElement?.closest('.tools details')) focus();
    void attempt(async () => {
      if (!held && (await change(changes, then && { tabId: tab.id, also: then }))) changed();
    });
  };
  const select = ({ anchor, end }: Selection) => {
    pointed.current = undefined;
    // Of merged cells, the first one is the one that counts.
    const { top: row, left: column } = withMerges(tab, around(anchor, anchor));
    const isSame = anchor.row === end.row && anchor.column === end.column;
    setSelection({ anchor: { row, column }, end: isSame ? { row, column } : end });
  };
  const move = (down: number, right: number, extend = false) => {
    const from = extend ? selection.end : anchor;
    const { rows, columns } = sizeOf(tab);
    const whole = withMerges(tab, around(from, from));
    const isHidden = ({ row, column }: Spot) =>
      tab.heights?.[row] === 0 || tab.widths?.[columnName(column)] === 0;
    let spot = {
      row: (down > 0 && !extend ? whole.bottom : from.row) + down,
      column: (right > 0 && !extend ? whole.right : from.column) + right,
    };
    const isIn = () =>
      spot.row >= 1 && spot.column >= 1 && spot.row <= rows && spot.column <= columns;
    const [stepDown, stepRight] = [Math.sign(down), Math.sign(right)];
    while (isIn() && isHidden(spot)) {
      spot = { row: spot.row + stepDown, column: spot.column + stepRight };
    }
    if (!isIn()) {
      spot = {
        row: Math.max(1, Math.min(rows, spot.row)),
        column: Math.max(1, Math.min(columns, spot.column)),
      };
      if (isHidden(spot)) return;
    }
    select(extend ? { anchor, end: spot } : alone(spot));
  };
  /** To the next edge between empty and full cells. */
  const jump = (down: number, right: number, extend: boolean) => {
    const { rows, columns } = sizeOf(tab);
    const from = extend ? selection.end : anchor;
    const isIn = ({ row, column }: Spot) =>
      row >= 1 && column >= 1 && row <= rows && column <= columns;
    const isFull = (spot: Spot) => shownIn(tab.cells[cellName(spot)]) !== '';
    const next = ({ row, column }: Spot) => ({ row: row + down, column: column + right });
    let spot = from;
    const inside = isFull(from) && isIn(next(from)) && isFull(next(from));
    while (isIn(next(spot))) {
      if (inside && !isFull(next(spot))) break;
      spot = next(spot);
      if (!inside && isFull(spot)) break;
    }
    select(extend ? { anchor, end: spot } : alone(spot));
  };
  const keep = () => {
    if (!draft) return;
    setDraft(undefined);
    pointed.current = undefined;
    if (draft.text !== typedIn(cell)) {
      act(
        [{ do: 'enter', tabId: tab.id, cells: { [name]: draft.text } }],
        look?.wrap ? fitRows(tab, anchor.row, anchor.row) : undefined,
      );
    }
  };
  const edit = () => !held && setDraft({ text: typedIn(cell), moves: false });
  const clear = () => {
    const full = [...spotsIn(range)].map(cellName).filter((one) => tab.cells[one]?.in);
    if (full.length === 0) return;
    act([{ do: 'enter', tabId: tab.id, cells: Object.fromEntries(full.map((one) => [one, ''])) }]);
  };
  const dress = (look: { [name in keyof CellLook]: CellLook[name] | null }) =>
    act(
      [{ do: 'look', tabId: tab.id, cells: rangeName(range), look }],
      'wrap' in look || 'size' in look ? fitRows(tab, range.top, range.bottom) : undefined,
    );
  const [chartId, setChartId] = useState<string>();
  const chart = tab.charts?.find(({ id }) => id === chartId);
  const putChart = (chart: SheetChart) => act([{ do: 'chart', tabId: tab.id, chart }]);
  /** What to work on: the chosen cells, or all around the one that is chosen. */
  const block = () => {
    if (isMany) {
      const { rows, columns } = sizeOf(tab, false);
      return {
        ...range,
        bottom: Math.min(range.bottom, rows),
        right: Math.min(range.right, columns),
      };
    }
    return blockAround(tab, anchor);
  };
  const addChart = () =>
    void attempt(async () => {
      const cells = block();
      const found = chartFrom(tab, cells);
      if (!found) throw new Error(words.noNumbersChosen);
      const id = crypto.randomUUID();
      const [one] = found.series;
      const title =
        found.series.length === 1 && one?.name ? shownIn(tab.cells[one.name.cells]) : '';
      const at = cellName({
        row: cells.top,
        column: Math.min(mostColumns, cells.right + 2),
      });
      const made: SheetChart = { ...found, ...usualChart, id, type: 'bar', title, at };
      if (await change([{ do: 'chart', tabId: tab.id, chart: made }])) changed();
      setChartId(id);
    });
  const sort = (down: boolean) =>
    void attempt(async () => {
      const all = block();
      const head = hasHead(tab, all) ? { ...all, top: all.top + 1 } : all;
      const cells = isMany ? head : withoutTotals(tab, head);
      if (tab.merges?.some((name) => meet(rangeOf(name)!, cells))) {
        throw new Error(words.noSortMerged);
      }
      const column = columnName(Math.max(cells.left, Math.min(cells.right, anchor.column)));
      const made: SheetChange = {
        do: 'sort',
        tabId: tab.id,
        cells: rangeName(cells),
        column,
        down,
      };
      const also = fitRows(tab, cells.top, cells.bottom);
      focus();
      if (await change([made], { tabId: tab.id, also })) changed();
    });
  const isMerged = tab.merges?.some((name) => meet(rangeOf(name)!, range)) === true;
  /** Nothing is as high or wide as what is hidden. */
  const hide = (what: 'rows' | 'columns') =>
    act(
      [
        ...spotsIn(
          what === 'rows' ? { ...range, right: range.left } : { ...range, bottom: range.top },
        ),
      ].map(({ row, column }): SheetChange =>
        what === 'rows'
          ? { do: 'height', tabId: tab.id, row, height: 0 }
          : { do: 'width', tabId: tab.id, column: columnName(column), width: 0 },
      ),
    );
  const hidden = [
    ...Object.entries(tab.heights ?? {}).flatMap(([row, height]): SheetChange[] =>
      height === 0 ? [{ do: 'height', tabId: tab.id, row: Number(row), height: null }] : [],
    ),
    ...Object.entries(tab.widths ?? {}).flatMap(([column, width]): SheetChange[] =>
      width === 0 ? [{ do: 'width', tabId: tab.id, column, width: usualWidth }] : [],
    ),
  ];
  const openTab = (id: string) => {
    keep();
    setTabId(id);
    setChartId(undefined);
    setSelection(alone(start));
  };
  const fill = (down: boolean) => {
    const from = down ? { ...range, bottom: range.top } : { ...range, right: range.left };
    const to = down ? { ...range, top: range.top + 1 } : { ...range, left: range.left + 1 };
    if (to.top > to.bottom || to.left > to.right) return;
    act([{ do: 'copy', tabId: tab.id, cells: rangeName(from), to: rangeName(to) }]);
  };
  const addSum = () => {
    const numbers = besideNumbers(tab, anchor);
    setDraft({ text: `=SUM(${numbers ?? ''})`, moves: false });
    requestAnimationFrame(() => {
      const at = `=SUM(${numbers ?? ''}`.length;
      field.current?.setSelectionRange(at, at);
    });
  };

  /** A press on other cells while a formula is typed puts their name in it. */
  const point = (next: Selection, by: 'press' | 'drag'): boolean => {
    if (!draft || !isFormula) return false;
    const typed = document.activeElement === bar.current ? bar.current! : field.current!;
    const cursor = typed.selectionStart ?? draft.text.length;
    const was = pointed.current;
    const goesOn = was !== undefined && cursor === was.to;
    if (!goesOn && !/[=(,+\-*/^&<>:;]\s*$/.test(draft.text.slice(0, cursor))) return false;
    const [from, to] = goesOn ? [was.from, was.to] : [cursor, cursor];
    const first = by === 'drag' && was ? was.anchor : next.end;
    const name = rangeName(around(first, next.end));
    setDraft({ text: draft.text.slice(0, from) + name + draft.text.slice(to), moves: false });
    pointed.current = { from, to: from + name.length, anchor: first };
    requestAnimationFrame(() => {
      typed.focus();
      typed.setSelectionRange(from + name.length, from + name.length);
    });
    return true;
  };

  const typing = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const { key, shiftKey } = event;
    const control = event.ctrlKey || event.metaKey;
    const arrows: Record<string, [number, number]> = {
      ...{ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] },
    };
    const done = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (key === 'Enter' || key === 'Tab') {
      return done(() => {
        keep();
        const by = shiftKey ? -1 : 1;
        if (key === 'Enter') move(by, 0);
        else move(0, by);
        focus();
      });
    }
    if (draft) {
      if (key === 'Escape') {
        event.stopPropagation();
        return done(() => {
          setDraft(undefined);
          focus();
        });
      }
      if (arrows[key] && draft.moves && !isFormula) {
        return done(() => {
          keep();
          move(...arrows[key]!);
        });
      }
      return;
    }
    if (arrows[key]) {
      return done(() =>
        control ? jump(...arrows[key]!, shiftKey) : move(...arrows[key]!, shiftKey),
      );
    }
    if (key === 'F2') return done(edit);
    if (key === 'Delete' || key === 'Backspace') {
      return done(() => {
        if (chart) act([{ do: 'delete-chart', tabId: tab.id, chartId: chart.id }]);
        else clear();
      });
    }
    if (key === 'PageDown' || key === 'PageUp') {
      return done(() => move(key === 'PageDown' ? 20 : -20, 0, shiftKey));
    }
    if (key === 'Home') {
      return done(() => {
        const spot = { row: control ? 1 : anchor.row, column: 1 };
        select(shiftKey ? { anchor, end: spot } : alone(spot));
      });
    }
    if (!control) return;
    const letter = key.toLowerCase();
    if (letter === 'z' || letter === 'y') {
      return done(() => {
        if (!held && go(letter === 'z' && !shiftKey)) changed();
      });
    }
    if (letter === 'b') return done(() => dress({ bold: look?.bold ? null : true }));
    if (letter === 'i') return done(() => dress({ italic: look?.italic ? null : true }));
    if (letter === 'u') return done(() => dress({ underline: look?.underline ? null : true }));
    if (letter === 'd') return done(() => fill(true));
    if (letter === 'r' && !shiftKey) return done(() => fill(false));
    if (letter === 'a') {
      const { rows, columns } = sizeOf(tab, false);
      return done(() => select({ anchor: start, end: { row: rows, column: columns } }));
    }
  };

  const copy = (event: ClipboardEvent, isCut: boolean) => {
    if (draft) return;
    event.preventDefault();
    const { rows, columns } = sizeOf(tab, false);
    // Of whole rows and columns, only what is used.
    const cells = {
      ...range,
      bottom: Math.max(range.top, Math.min(range.bottom, rows)),
      right: Math.max(range.left, Math.min(range.right, columns)),
    };
    const lines: string[][] = [];
    for (const { row, column } of spotsIn(cells)) {
      (lines[row - cells.top] ??= []).push(shownIn(tab.cells[cellName({ row, column })]));
    }
    const text = toText(lines);
    event.clipboardData.setData('text/plain', text);
    copied.current = { text, tabId: tab.id, cells: rangeName(cells), isCut };
  };
  const paste = (event: ClipboardEvent) => {
    if (draft) return;
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    if (text === '') return;
    const own = copied.current;
    const toTabId = tab.id;
    const corner = { row: range.top, column: range.left };
    if (own && own.text.replaceAll('\r', '') === text.replaceAll('\r', '')) {
      const from = rangeOf(own.cells)!;
      const to = {
        top: range.top,
        left: range.left,
        bottom: Math.max(range.bottom, range.top + from.bottom - from.top),
        right: Math.max(range.right, range.left + from.right - from.left),
      };
      if (!own.isCut) {
        act([{ do: 'copy', tabId: own.tabId, cells: own.cells, to: rangeName(to), toTabId }]);
      } else {
        // What was cut keeps its formulas as they are.
        const source = sheet.tabs.find(({ id }) => id === own.tabId)!;
        const taken = [...spotsIn(from)].map((spot) => {
          const target = {
            row: spot.row - from.top + corner.row,
            column: spot.column - from.left + corner.column,
          };
          return {
            name: cellName(spot),
            target: cellName(target),
            typed: source.cells[cellName(spot)]?.in,
          };
        });
        act([
          {
            ...{ do: 'enter', tabId: own.tabId },
            cells: Object.fromEntries(taken.map(({ name }) => [name, ''])),
          },
          {
            ...{ do: 'enter', tabId: toTabId },
            cells: Object.fromEntries(taken.map(({ target, typed = '' }) => [target, typed])),
          },
        ]);
        copied.current = undefined;
      }
      select({ anchor: corner, end: { row: to.bottom, column: to.right } });
      return;
    }
    const rows = rowsIn(text);
    const cells: Record<string, string> = {};
    for (const [down, line] of rows.entries()) {
      for (const [right, typed] of line.entries()) {
        const spot = { row: corner.row + down, column: corner.column + right };
        if (spot.row <= mostRows && spot.column <= mostColumns) cells[cellName(spot)] = typed;
      }
    }
    act([{ do: 'enter', tabId: tab.id, cells }]);
    const wide = Math.max(...rows.map(({ length }) => length));
    select({
      anchor: corner,
      end: { row: corner.row + rows.length - 1, column: corner.column + wide - 1 },
    });
  };

  // What is chosen is added up, as soon as it is more than one cell.
  const cells = rangeName(range);
  const [sums, setSums] = useState<{ of: string; shown: string[] }>();
  useEffect(() => {
    if (!isMany) return;
    let isOld = false;
    const timer = setTimeout(() => {
      void engine
        .then((calculator) => {
          if (isOld) return;
          const formulas = ['SUM', 'AVERAGE', 'COUNT'].map((name) => `=${name}(${cells})`);
          setSums({ of: cells, shown: calculator.ask(sheet, tab.id, formulas) });
        })
        .catch(() => undefined);
    }, 120);
    return () => {
      isOld = true;
      clearTimeout(timer);
    };
  }, [engine, sheet, tab.id, cells, isMany]);

  const openPlace = (tabId: string, cells: string) => {
    const place = rangeOf(cells);
    if (!place) return;
    setTabId(tabId);
    select({
      anchor: { row: place.top, column: place.left },
      end: { row: place.bottom, column: place.right },
    });
  };
  const places = cellPlaces({ tabs: sheet.tabs, tab, range: cells, show: openPlace });
  const button = (
    label: string,
    shown: ReactNode,
    act: () => void,
    { on, disabled = false }: { on?: boolean; disabled?: boolean } = {},
  ) => (
    <button
      type="button"
      className="plain"
      aria-label={label}
      title={label}
      disabled={disabled}
      {...(on !== undefined && { 'aria-pressed': on })}
      onMouseDown={(event) => event.preventDefault()}
      onClick={act}
    >
      {shown}
    </button>
  );
  const kind = formatKind(look?.format);
  const align = look?.align;
  const [high, wide] = [range.bottom - range.top + 1, range.right - range.left + 1];
  const all = sizeOf(tab);
  const isAllRows = range.top === 1 && range.bottom >= all.rows;
  const isAllColumns = range.left === 1 && range.right >= all.columns;
  const rowsOrColumns = (
    act_: 'insert' | 'delete',
    what: 'rows' | 'columns',
    at: number,
    count: number,
  ) => {
    act([{ do: act_, tabId: tab.id, what, at, count }]);
    focus();
  };
  const freeze = (rows: number, columns: number) =>
    act([{ do: 'freeze', tabId: tab.id, rows, columns }]);
  const error = cell?.is === 'error' && !draft ? shownIn(cell) : undefined;
  const typed = draft?.text ?? typedIn(cell);
  return (
    <Frame
      frame={frame}
      places={places}
      selection={{
        text: `The cells ${cells} in the tab "${tab.name}".`,
        shown: places.next.shown,
      }}
      tools={
        <fieldset className="tools" disabled={held} aria-label={words.formatting}>
          {button(words.bold, <b>B</b>, () => dress({ bold: look?.bold ? null : true }), {
            on: look?.bold === true,
          })}
          {button(words.italic, <i>I</i>, () => dress({ italic: look?.italic ? null : true }), {
            on: look?.italic === true,
          })}
          {button(
            words.underline,
            <u>U</u>,
            () => dress({ underline: look?.underline ? null : true }),
            {
              on: look?.underline === true,
            },
          )}
          {button(words.strike, <s>S</s>, () => dress({ strike: look?.strike ? null : true }), {
            on: look?.strike === true,
          })}
          <select
            className="size"
            aria-label={words.letterSize}
            title={words.letterSize}
            value={look?.size ?? usualSize}
            onChange={(event) => {
              const size = Number(event.target.value);
              dress({ size: size === usualSize ? null : size });
              focus();
            }}
          >
            {[...new Set([...sizes, look?.size ?? usualSize])]
              .sort((a, b) => a - b)
              .map((size) => (
                <option key={size}>{size}</option>
              ))}
          </select>
          <Colours
            icon="letterColour"
            label={words.letterColour}
            none={words.usualColour}
            colours={letterColours}
            now={look?.color}
            pick={(color) => dress({ color })}
          />
          <Colours
            icon="fillColour"
            label={words.fillColour}
            none={words.noColour}
            colours={fillColours}
            now={look?.fill}
            pick={(fill) => dress({ fill })}
          />
          <Drop icon="borders" label={words.borders} compact closes>
            {(['all', 'outer', 'top', 'bottom', 'none'] as const).map((which) => (
              <button
                key={which}
                type="button"
                className="plain"
                onClick={() => act([{ do: 'lines', tabId: tab.id, cells, which }])}
              >
                {words.borderKinds[which]}
              </button>
            ))}
            <button
              type="button"
              className="plain"
              onClick={() =>
                act([{ do: 'lines', tabId: tab.id, cells, which: 'outer', thick: true }])
              }
            >
              {words.thickBorder}
            </button>
          </Drop>
          <span className="rule" />
          {(['left', 'center', 'right'] as const).map((side) => (
            <span key={side}>
              {button(
                words.alignments[side],
                <Icon name={`${side}Side`} />,
                () => dress({ align: align === side ? null : side }),
                { on: align === side },
              )}
            </span>
          ))}
          {button(
            words.wrapText,
            <Icon name="wrap" />,
            () => dress({ wrap: look?.wrap ? null : true }),
            { on: look?.wrap === true },
          )}
          {button(
            words.mergeCells,
            <Icon name="merge" />,
            () => act([{ do: isMerged ? 'unmerge' : 'merge', tabId: tab.id, cells }]),
            { on: isMerged, disabled: !isMany && !isMerged },
          )}
          <span className="rule" />
          <select
            aria-label={words.numberLook}
            title={words.numberLook}
            value={kind}
            onChange={(event) => {
              dress({ format: formats[event.target.value] ?? null });
              focus();
            }}
          >
            <option value="general">{words.numberLooks.general}</option>
            <option value="number">{words.numberLooks.number}</option>
            {currencies.map((sign) => (
              <option key={sign} value={sign}>
                {sign}
              </option>
            ))}
            <option value="percent">{words.numberLooks.percent}</option>
            <option value="date">{words.numberLooks.date}</option>
            {kind === 'other' && <option value="other">{words.numberLooks.other}</option>}
          </select>
          {button(words.fewerDecimals, '.0', () =>
            dress({ format: withDecimals(look?.format, false) }),
          )}
          {button(words.moreDecimals, '.00', () =>
            dress({ format: withDecimals(look?.format, true) }),
          )}
          <span className="rule" />
          {button(words.addSum, 'Σ', addSum)}
          {button(words.addChart, <Icon name="chartBars" />, addChart)}
          <Drop icon="sort" label={words.sortRows} compact closes>
            {[false, true].map((down) => (
              <button key={String(down)} type="button" className="plain" onClick={() => sort(down)}>
                {(down ? words.sortDown : words.sortUp)(columnName(anchor.column))}
              </button>
            ))}
          </Drop>
          <Drop icon="table" label={words.rowsAndColumns} compact closes>
            {(
              [
                [words.rowAbove, 'insert', 'rows', range.top, 1],
                [words.rowBelow, 'insert', 'rows', range.bottom + 1, 1],
                [words.columnBefore, 'insert', 'columns', range.left, 1],
                [words.columnAfter, 'insert', 'columns', range.right + 1, 1],
                [words.takeRows(high), 'delete', 'rows', range.top, high],
                [words.takeColumns(wide), 'delete', 'columns', range.left, wide],
              ] as const
            ).map(
              ([label, act, what, at, count]) =>
                // Who chose a whole row means the row, and none of its columns.
                !(what === 'rows' ? isAllRows : isAllColumns) && (
                  <button
                    key={label}
                    type="button"
                    className="plain"
                    onClick={() => rowsOrColumns(act, what, at, count)}
                  >
                    {label}
                  </button>
                ),
            )}
            <hr />
            {(
              [
                [words.hideRows(high), () => hide('rows'), !isAllRows],
                [words.hideColumns(wide), () => hide('columns'), !isAllColumns],
                [words.showHidden, () => act(hidden), hidden.length > 0],
                [words.freezeTop, () => freeze(1, 0), tab.frozen?.rows !== 1],
                [
                  words.freezeHere(name),
                  () => freeze(anchor.row - 1, anchor.column - 1),
                  name !== 'A1',
                ],
                [words.unfreeze, () => freeze(0, 0), tab.frozen !== undefined],
              ] as const
            ).map(
              ([label, act, isShown]) =>
                isShown && (
                  <button key={label} type="button" className="plain" onClick={act}>
                    {label}
                  </button>
                ),
            )}
          </Drop>
          <span className="rule" />
          {button(words.undo, <Icon name="undo" />, () => go(true) && changed(), {
            disabled: past.before.length === 0,
          })}
          {button(words.redo, <Icon name="redo" />, () => go(false) && changed(), {
            disabled: past.after.length === 0,
          })}
          <div className="formula-bar">
            <output>{cells}</output>
            <input
              ref={bar}
              aria-label={words.whatIsTyped}
              placeholder={words.cellHint}
              value={typed}
              spellCheck={false}
              autoComplete="off"
              onFocus={() => draft === undefined && edit()}
              onChange={(event) => setDraft({ text: event.target.value, moves: false })}
              onKeyDown={typing}
            />
          </div>
        </fieldset>
      }
    >
      <div
        className="sheet-desk"
        aria-label={words.sheetCells}
        role="group"
        onBlur={(event) => {
          const next = event.relatedTarget;
          // Going to the other field for the same cell goes on with it.
          if (next !== field.current && next !== bar.current && !pointed.current) keep();
        }}
      >
        <SheetBrand value={brand}>
          <Grid
            tab={tab}
            selection={selection}
            select={(next, by) => {
              if (point(next, by)) return;
              keep();
              select(next);
              focus();
            }}
            marked={[
              ...(frame.pane === 'comments'
                ? notedCells(frame.comments.value?.threads, tab, frame.thread, frame.openThread)
                : []),
              ...(frame.idea
                ? (marks[tab.id] ?? []).map((cells) => ({ cells, className: 'new-cells' }))
                : []),
            ]}
            resize={(column, width) =>
              act([{ do: 'width', tabId: tab.id, column, width }], fitRows(tab, 1, mostRows))
            }
            resizeRow={(row, height) => act([{ do: 'height', tabId: tab.id, row, height }])}
            fit={(column) => fitWidth(tab, column)}
            {...(!held && {
              fill: (to: string) => {
                act([{ do: 'fill', tabId: tab.id, cells, to }]);
                const all = rangeOf(to)!;
                select({
                  anchor: { row: all.top, column: all.left },
                  end: { row: all.bottom, column: all.right },
                });
              },
              charts: {
                chosen: chartId,
                choose: (id: string | undefined) => {
                  keep();
                  setChartId(id);
                  focus();
                },
                change: putChart,
                tools: chart && (
                  <ChartTools
                    key={chart.id}
                    chart={chart}
                    change={putChart}
                    remove={() => act([{ do: 'delete-chart', tabId: tab.id, chartId: chart.id }])}
                  />
                ),
              },
            })}
            onOpen={edit}
            editor={
              <input
                ref={field}
                className={draft ? 'typing' : ''}
                // It is as wide as what is typed.
                size={Math.max(8, (draft?.text.length ?? 0) + 2)}
                aria-label={`${name}. ${words.whatIsTyped}`}
                value={draft?.text ?? ''}
                readOnly={held}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="none"
                onChange={(event) =>
                  setDraft({ text: event.target.value, moves: draft?.moves ?? true })
                }
                onKeyDown={typing}
                onCopy={(event) => copy(event, false)}
                onCut={(event) => copy(event, true)}
                onPaste={paste}
              />
            }
          />
        </SheetBrand>
        <div className="sheet-foot">
          <Tabs
            tabs={sheet.tabs}
            open={tab.id}
            choose={openTab}
            {...(!held && {
              change: (made: SheetChange) => {
                keep();
                act([made]);
                if (made.do === 'add-tab') openTab(made.tabId);
              },
            })}
          />
          <p className={error ? 'wrong' : 'quiet'} role="status">
            {error
              ? `${name}: ${words.sheetProblem(error)}`
              : isMany && sums?.of === cells && sums.shown[2] !== '0'
                ? [words.sumOf, words.averageOf, words.countOf]
                    .map((label, at) => `${label} ${short(sums.shown[at]!)}`)
                    .join('  ·  ')
                : ''}
          </p>
        </div>
      </div>
    </Frame>
  );
}
