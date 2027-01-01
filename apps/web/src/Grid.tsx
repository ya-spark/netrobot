import {
  around,
  brightness,
  cellName,
  chartColours,
  type CellRange,
  columnName,
  lookOf as coloursOf,
  meet,
  mostColumns,
  mostRows,
  rangeName,
  rangeOf,
  type SheetCell,
  type SheetChart,
  type SheetTab,
  shownIn,
  type Spot,
  spotOf,
  usedRange,
  usualHeight,
  usualSize,
  usualWidth,
  withMerges,
} from '@netrobot/api';
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SheetBrand } from './Branded.js';
import { Chart } from './SlideView.js';
import { padding, wide } from './sheet-sizes.js';
import { words } from './words.js';

const headWidth = 46;
const headHeight = 28;
/** Drawn beyond the edges, so that nothing is empty while it moves. */
const beyond = 6;

/** Where the first cell was pressed, and where the other end is. */
export interface Selection {
  anchor: Spot;
  end: Spot;
}
/** All cells of it, with the whole of merged ones. */
export const chosenRange = (tab: SheetTab, { anchor, end }: Selection) =>
  withMerges(tab, around(anchor, end));

/** As many rows and columns as there are, with room to go on. */
export function sizeOf(tab: SheetTab, room = true) {
  const used = usedRange(tab);
  const charts = (tab.charts ?? []).map(({ at, width, height }) => {
    const { row, column } = spotOf(at)!;
    return { row: row + Math.ceil(height / 20), column: column + Math.ceil(width / 60) };
  });
  const rows = Math.max(used?.bottom ?? 0, ...charts.map(({ row }) => row));
  const columns = Math.max(used?.right ?? 0, ...charts.map(({ column }) => column));
  return {
    rows: Math.min(mostRows, room ? Math.max(100, rows + 50) : Math.max(1, rows)),
    columns: Math.min(mostColumns, room ? Math.max(26, columns + 8) : Math.max(1, columns)),
  };
}

/** What a cell is like on the screen. */
export const lookOf = ({ is, look }: SheetCell) =>
  [
    `to-${look?.align ?? (is === 'number' ? 'right' : is ? 'center' : 'left')}`,
    look?.bold && 'bold',
    look?.italic && 'italic',
    look?.underline && 'underlined',
    look?.strike && 'struck',
    look?.wrap && 'wraps',
    is === 'error' && 'wrong',
  ]
    .filter(Boolean)
    .join(' ');

/** Its own colours and size. Letters on a colour can be read, also on a dark screen. */
export function styleOf({ look, tone }: SheetCell): CSSProperties {
  const color =
    tone ?? look?.color ?? (look?.fill && (brightness(look.fill) > 0.3 ? '#191919' : '#ffffff'));
  return {
    ...(color && { color }),
    ...(look?.size && { fontSize: `${(look.size / usualSize).toFixed(3)}em` }),
  };
}

const sides = { t: 'Top', r: 'Right', b: 'Bottom', l: 'Left' } as const;
/** What is behind a cell and around it. */
export const backOf = ({ fill, lines = '' }: NonNullable<SheetCell['look']>): CSSProperties => ({
  ...(fill && { background: fill }),
  ...Object.fromEntries(
    [...lines].map((letter) => [
      `border${sides[letter.toLowerCase() as keyof typeof sides]}`,
      `${letter === letter.toLowerCase() ? 1 : 2}px solid ${fill ? '#333333' : 'var(--text)'}`,
    ]),
  ),
});

/** Where each row or column begins, and where the last one ends. */
function placesOf(count: number, sizeAt: (place: number) => number): number[] {
  const all = [0, 0];
  for (let place = 1; place <= count; place++) all.push(all[place]! + sizeAt(place));
  return all;
}
/** The row or column at this place. */
function findIn(places: number[], where: number): number {
  let [low, high] = [1, places.length - 2];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (places[middle]! <= where) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** A number that is cut off would be another number. */
const isCut = (text: string, look: SheetCell['look'], width: number) =>
  text.length * 16 > width - padding && wide(text, look ?? {}) > width - padding + 4;

const chartLook = {
  ...coloursOf({ theme: 'plain' }),
  ...{ back: 'var(--card)', text: 'var(--text)', quiet: 'var(--quiet)', line: 'var(--line)' },
};
export function ChartView({ chart }: { chart: SheetChart }) {
  const { type, title, width, height, data = { labels: [], series: [] } } = chart;
  const brand = useContext(SheetBrand);
  return (
    <figure className="sheet-chart-view">
      {title && <figcaption>{title}</figcaption>}
      <Chart
        chart={{ type, ...data }}
        look={{ ...chartLook, series: chartColours(brand) }}
        w={width - 24}
        h={height - (title ? 50 : 24)}
      />
    </figure>
  );
}

type Dragging = 'cells' | 'fill';

/** The cells of one tab. Only those in sight are drawn, so a large one is as quick as a small one. */
export function Grid(props: {
  tab: SheetTab;
  /** With empty rows and columns to go on in. */
  room?: boolean;
  selection: Selection;
  select(next: Selection, by: 'press' | 'drag'): void;
  /** Cells with a colour around them: comments, and what Netro changed. */
  marked?: { cells: string; className: string; onPress?: () => void; label?: string }[];
  /** Goes over the chosen cell, and takes what is typed. */
  editor?: ReactNode;
  resize?(column: string, width: number): void;
  /** Nothing in place of a height is the usual one. */
  resizeRow?(row: number, height: number | null): void;
  /** What a column would need to show all in it. */
  fit?(column: string): number;
  /** The corner of the chosen cells was pulled over these. */
  fill?(to: string): void;
  onOpen?(): void;
  charts?: {
    chosen: string | undefined;
    choose(id: string | undefined): void;
    change(chart: SheetChart): void;
    /** What can be changed in the chosen one. */
    tools: ReactNode;
  };
}) {
  const { tab, room = true, selection, select, marked = [], editor, onOpen } = props;
  const { resize, resizeRow, fit, fill, charts } = props;
  const { rows, columns } = useMemo(() => sizeOf(tab, room), [tab, room]);
  const [pulled, setPulled] = useState<{
    what: 'row' | 'column';
    place: number;
    size: number;
    was: number;
  }>();
  const lefts = useMemo(
    () =>
      placesOf(columns, (column) =>
        pulled?.what === 'column' && pulled.place === column
          ? pulled.size
          : (tab.widths?.[columnName(column)] ?? usualWidth),
      ),
    [tab.widths, columns, pulled],
  );
  const tops = useMemo(
    () =>
      placesOf(rows, (row) =>
        pulled?.what === 'row' && pulled.place === row
          ? pulled.size
          : (tab.heights?.[row] ?? usualHeight),
      ),
    [tab.heights, rows, pulled],
  );
  const merges = useMemo(() => {
    const all = (tab.merges ?? []).map((name) => rangeOf(name)!);
    const inside = new Set<string>();
    for (const { top, left, bottom, right } of all) {
      for (let row = top; row <= Math.min(bottom, rows); row++) {
        for (let column = left; column <= Math.min(right, columns); column++) {
          inside.add(cellName({ row, column }));
        }
      }
    }
    return { all, inside };
  }, [tab.merges, rows, columns]);

  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, width: 1200, height: 800 });
  useLayoutEffect(() => {
    const now = box.current!;
    const look = () =>
      setView({
        ...{ top: now.scrollTop, left: now.scrollLeft },
        ...{ width: now.clientWidth, height: now.clientHeight },
      });
    look();
    now.addEventListener('scroll', look, { passive: true });
    const watch = new ResizeObserver(look);
    watch.observe(now);
    return () => {
      now.removeEventListener('scroll', look);
      watch.disconnect();
    };
  }, []);

  // What stays in sight leaves room for the rest, also on a phone.
  let frozen = tab.frozen ?? { rows: 0, columns: 0 };
  frozen = { rows: Math.min(frozen.rows, rows), columns: Math.min(frozen.columns, columns) };
  if (tops[frozen.rows + 1]! > view.height * 0.6) frozen = { ...frozen, rows: 0 };
  if (lefts[frozen.columns + 1]! > view.width * 0.6) frozen = { ...frozen, columns: 0 };
  const kept = { high: tops[frozen.rows + 1]!, wide: lefts[frozen.columns + 1]! };

  // The end of what is chosen stays in sight.
  const { row: endRow, column: endColumn } = selection.end;
  const range = chosenRange(tab, selection);
  const follow = useEffectEvent(() => {
    const now = box.current!;
    const [top = 0, bottom = 0] = [tops[endRow], tops[endRow + 1]];
    const [left = 0, right = 0] = [lefts[endColumn], lefts[endColumn + 1]];
    const [high, wide] = [now.clientHeight - headHeight, now.clientWidth - headWidth];
    // A whole column or row ends out of sight, and nobody means its end.
    const isColumn = range.top === 1 && range.bottom >= rows;
    const isRow = range.left === 1 && range.right >= columns;
    if (!isColumn && endRow > frozen.rows) {
      if (top - kept.high < now.scrollTop) now.scrollTop = top - kept.high;
      else if (bottom > now.scrollTop + high) now.scrollTop = Math.min(top, bottom - high);
    }
    if (!isRow && endColumn > frozen.columns) {
      if (left - kept.wide < now.scrollLeft) now.scrollLeft = left - kept.wide;
      else if (right > now.scrollLeft + wide) {
        now.scrollLeft = Math.min(left - kept.wide, right - wide);
      }
    }
  });
  useEffect(() => follow(), [endRow, endColumn, tab.id]);

  const shownRows = {
    from: Math.max(frozen.rows + 1, findIn(tops, view.top + kept.high) - beyond),
    to: Math.min(rows, findIn(tops, view.top + view.height) + beyond),
  };
  const shownColumns = {
    from: Math.max(frozen.columns + 1, findIn(lefts, view.left + kept.wide) - 2),
    to: Math.min(columns, findIn(lefts, view.left + view.width) + 1),
  };

  const place = ({ top, left, bottom, right }: CellRange) => {
    const [x, y] = [lefts[Math.min(left, columns)]!, tops[Math.min(top, rows)]!];
    return {
      top: y,
      left: headWidth + x,
      width: lefts[Math.min(right, columns) + 1]! - x,
      height: tops[Math.min(bottom, rows) + 1]! - y,
    };
  };
  const spotAt = (event: { clientX: number; clientY: number }): Spot => {
    const sheet = body.current!.getBoundingClientRect();
    const frame = box.current!.getBoundingClientRect();
    const [x, y] = [event.clientX - headWidth, event.clientY];
    const inKept = {
      column: x - frame.left < kept.wide,
      row: y - frame.top - headHeight < kept.high,
    };
    return {
      row: findIn(tops, inKept.row ? y - frame.top - headHeight : y - sheet.top),
      column: findIn(lefts, inKept.column ? x - frame.left : x - sheet.left),
    };
  };

  const [drags, setDrags] = useState<Dragging>();
  const [filling, setFilling] = useState<CellRange>();
  const press = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (event.button !== 0 || target.closest('input, textarea, button, select, .sheet-chart')) {
      return;
    }
    // The field that takes what is typed keeps the cursor.
    event.preventDefault();
    charts?.choose(undefined);
    if (target.closest('.fill-corner')) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setFilling(range);
      setDrags('fill');
      return;
    }
    const spot = spotAt(event);
    const side = target.closest('.grid-side-head');
    const end = side ? { row: spot.row, column: columns } : spot;
    const from = side ? { row: spot.row, column: 1 } : spot;
    select({ anchor: event.shiftKey ? selection.anchor : from, end }, 'press');
    if (event.pointerType !== 'mouse') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrags('cells');
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (!drags) return;
    const spot = spotAt(event);
    if (drags === 'fill') {
      // It goes one way only.
      const down = Math.max(spot.row - range.bottom, range.top - spot.row, 0);
      const across = Math.max(spot.column - range.right, range.left - spot.column, 0);
      setFilling(
        down >= across
          ? {
              ...range,
              top: Math.min(range.top, spot.row),
              bottom: Math.max(range.bottom, spot.row),
            }
          : {
              ...range,
              left: Math.min(range.left, spot.column),
              right: Math.max(range.right, spot.column),
            },
      );
      return;
    }
    const isRow = range.left === 1 && range.right >= columns;
    const end = isRow ? { row: spot.row, column: columns } : spot;
    if (end.row !== endRow || end.column !== endColumn) {
      select({ anchor: selection.anchor, end }, 'drag');
    }
  };
  const drop = () => {
    if (drags === 'fill' && filling && rangeName(filling) !== rangeName(range)) {
      fill?.(rangeName(filling));
    }
    setFilling(undefined);
    setDrags(undefined);
  };

  const anchorName = cellName(selection.anchor);
  /** A part of the cells: those that scroll, and those that stay. */
  const pane = (shown: CellRange): ReactNode => {
    if (shown.bottom < shown.top || shown.right < shown.left) return null;
    const { all, inside } = merges;
    const backs: ReactNode[] = [];
    const texts: ReactNode[] = [];
    const draw = (name: string, cell: SheetCell, range: CellRange, textRange = range) => {
      const { look } = cell;
      const text = shownIn(cell);
      const isMerged = range.top !== range.bottom || range.left !== range.right;
      if (look?.fill || look?.lines || isMerged) {
        const { top, left, width, height } = place(range);
        backs.push(
          <div
            key={`${name} back`}
            className={isMerged ? 'cell-back whole' : 'cell-back'}
            style={{
              ...{ top: top - 1, left: left - 1, width: width + 1, height: height + 1 },
              ...(look && backOf(look)),
            }}
          />,
        );
      }
      if (text === '') return;
      texts.push(
        <div
          key={name}
          className={`cell ${lookOf(cell)}`}
          style={{ ...place(textRange), ...styleOf(cell) }}
          title={cell.is === 'error' ? words.sheetProblem(text) : cell.is ? text : undefined}
          data-cell={name}
        >
          <span className={textRange.right > range.right && !look?.fill ? 'long' : ''}>
            {cell.is === 'number' && !look?.wrap && isCut(text, look, place(range).width)
              ? '###'
              : text}
          </span>
        </div>,
      );
    };
    for (let row = shown.top; row <= shown.bottom; row++) {
      if (tops[row] === tops[row + 1]) continue;
      // Words that are longer than their cell go on over empty ones, also from out of sight.
      const first = Math.max(shown.left === 1 ? 1 : frozen.columns + 1, shown.left - 4);
      for (let column = first; column <= shown.right; column++) {
        const name = cellName({ row, column });
        const cell = tab.cells[name];
        if (!cell || lefts[column] === lefts[column + 1] || inside.has(name)) continue;
        let right = column;
        const { look } = cell;
        if (!cell.is && !look?.wrap && (look?.align ?? 'left') === 'left' && shownIn(cell)) {
          while (right < shown.right && right < column + 8) {
            const next = cellName({ row, column: right + 1 });
            const beside = tab.cells[next];
            if (shownIn(beside) !== '' || beside?.look?.fill || inside.has(next)) break;
            right++;
          }
        }
        const range = { top: row, bottom: row, left: column, right: column };
        draw(name, cell, range, { ...range, right });
      }
    }
    for (const merge of all) {
      if (!meet(merge, shown)) continue;
      const name = cellName({ row: merge.top, column: merge.left });
      draw(name, tab.cells[name] ?? {}, merge);
    }
    /** The part of something over the cells that is in this pane. */
    const over = ({ top, left, bottom, right }: CellRange) => {
      const part = {
        top: Math.max(top, shown.top),
        left: Math.max(left, shown.left),
        bottom: Math.min(bottom, shown.bottom),
        right: Math.min(right, shown.right),
      };
      return part.top <= part.bottom && part.left <= part.right ? place(part) : undefined;
    };
    const active = withMerges(tab, around(selection.anchor, selection.anchor));
    const isActive = over(active);
    const chosen = over(range);
    const corner =
      fill && range.bottom <= shown.bottom && range.right <= shown.right && chosen && !filling;
    const fillTo = filling && over(filling);
    const area = place(shown);
    return (
      <>
        {Array.from({ length: shown.bottom - shown.top + 1 }, (_, at) => shown.top + at).map(
          (row) => (
            <i
              key={`r${row}`}
              className="line across"
              style={{ top: tops[row + 1]! - 1, left: area.left, width: area.width }}
            />
          ),
        )}
        {Array.from({ length: shown.right - shown.left + 1 }, (_, at) => shown.left + at).map(
          (column) => (
            <i
              key={`c${column}`}
              className="line down"
              style={{
                ...{ left: headWidth + lefts[column + 1]! - 1, top: area.top, height: area.height },
              }}
            />
          ),
        )}
        {backs}
        {texts}
        {marked.map(({ cells, className, onPress, label }, at) => {
          const range = rangeOf(cells);
          const where =
            range && over(onPress ? { ...range, bottom: range.top, left: range.right } : range);
          if (!where) return null;
          return onPress ? (
            <button
              key={at}
              type="button"
              className={`marked ${className}`}
              style={where}
              aria-label={label}
              title={label}
              onClick={onPress}
            />
          ) : (
            <div key={at} className={`marked ${className}`} style={where} />
          );
        })}
        {chosen && <div className="chosen-cells" style={chosen} />}
        {fillTo && <div className="fill-cells" style={fillTo} />}
        {isActive && (
          <div className="active-cell" style={isActive}>
            {active.top >= shown.top && active.left >= shown.left && editor}
          </div>
        )}
        {corner && (
          <span
            className="fill-corner"
            title={words.fillOn}
            style={{ top: chosen.top + chosen.height - 4, left: chosen.left + chosen.width - 4 }}
          />
        )}
      </>
    );
  };

  /** Pulls an edge between two rows or columns. */
  const edge = (what: 'row' | 'column', at: number) => {
    const places = what === 'row' ? tops : lefts;
    const now = places[at + 1]! - places[at]!;
    const where = ({ clientX, clientY }: PointerEvent) => (what === 'row' ? clientY : clientX);
    const set = (size: number | null) => {
      if (what === 'row') resizeRow?.(at, size);
      else if (size !== null) resize?.(columnName(at), size);
    };
    return (
      <span
        className={`pull pull-${what}`}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.dataset['from'] = String(where(event) - now);
          setPulled({ what, place: at, size: now, was: now });
        }}
        onPointerMove={(event) => {
          const from = event.currentTarget.dataset['from'];
          if (pulled?.what !== what || pulled.place !== at || !from) return;
          const size = Math.round(where(event) - Number(from));
          const [least, most] = what === 'row' ? [14, 600] : [24, 800];
          setPulled({ ...pulled, size: Math.max(least, Math.min(most, size)) });
        }}
        onPointerUp={() => {
          if (pulled?.what !== what || pulled.place !== at) return;
          if (pulled.size !== pulled.was) set(pulled.size);
          setPulled(undefined);
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          set(what === 'row' ? null : (fit?.(columnName(at)) ?? usualWidth));
        }}
      />
    );
  };
  const columnHead = (column: number) =>
    lefts[column] !== lefts[column + 1] && (
      <div
        key={column}
        className={`grid-head ${column >= range.left && column <= range.right ? 'chosen' : ''}`}
        style={{ left: headWidth + lefts[column]!, width: lefts[column + 1]! - lefts[column]! }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          charts?.choose(undefined);
          const from = event.shiftKey ? selection.anchor.column : column;
          select({ anchor: { row: 1, column: from }, end: { row: rows, column } }, 'press');
        }}
      >
        {columnName(column)}
        {resize && edge('column', column)}
      </div>
    );
  const rowHead = (row: number) =>
    tops[row] !== tops[row + 1] && (
      <div
        key={row}
        className={`grid-head grid-side-head ${row >= range.top && row <= range.bottom ? 'chosen' : ''}`}
        style={{ top: tops[row], height: tops[row + 1]! - tops[row]! }}
      >
        {row}
        {resizeRow && edge('row', row)}
      </div>
    );
  const count = (from: number, to: number) =>
    Array.from({ length: Math.max(0, to - from + 1) }, (_, at) => from + at);
  const total = { width: headWidth + lefts[columns + 1]!, height: tops[rows + 1]! };
  const side = { left: 1, right: frozen.columns };
  const top = { top: 1, bottom: frozen.rows };
  const middle = { top: shownRows.from, bottom: shownRows.to };
  const across = { left: shownColumns.from, right: shownColumns.to };
  const active = tab.cells[anchorName];
  return (
    <div className="grid" ref={box}>
      <div className="grid-top" style={{ width: total.width }}>
        {count(shownColumns.from, shownColumns.to).map(columnHead)}
        <div className="grid-corner" style={{ width: headWidth + kept.wide }}>
          <button
            type="button"
            className="corner"
            aria-label={words.allCells}
            title={words.allCells}
            onClick={() =>
              select(
                { anchor: { row: 1, column: 1 }, end: { row: rows, column: columns } },
                'press',
              )
            }
          />
          {count(1, frozen.columns).map(columnHead)}
        </div>
      </div>
      <div
        className="grid-body"
        ref={body}
        style={total}
        onPointerDown={press}
        onPointerMove={drag}
        onPointerUp={drop}
        onPointerCancel={drop}
        onDoubleClick={(event) => {
          if (!(event.target as Element).closest('.grid-head, .sheet-chart')) onOpen?.();
        }}
      >
        <div className="grid-cells" style={total}>
          {pane({ ...middle, ...across })}
          {(tab.charts ?? []).map((chart) => {
            const spot = spotOf(chart.at)!;
            return (
              <Placed
                key={chart.id}
                chart={chart}
                isOnTop={spot.row <= frozen.rows && view.top === 0}
                at={place({ top: spot.row, left: spot.column, bottom: 1, right: 1 })}
                charts={charts}
                spotAt={(x, y) =>
                  cellName({
                    row: findIn(tops, Math.max(0, y)),
                    column: findIn(lefts, Math.max(0, x - headWidth)),
                  })
                }
              />
            );
          })}
        </div>
        <div
          className={`grid-side ${frozen.columns ? 'kept' : ''}`}
          style={{ width: headWidth + kept.wide, height: total.height }}
        >
          {count(shownRows.from, shownRows.to).map(rowHead)}
          {frozen.columns > 0 && pane({ ...middle, ...side })}
        </div>
        {frozen.rows > 0 && (
          <div className="grid-kept" style={{ width: total.width, height: kept.high }}>
            {pane({ ...top, ...across })}
            <div
              className={`grid-side ${frozen.columns ? 'kept' : ''}`}
              style={{ width: headWidth + kept.wide, height: kept.high }}
            >
              {count(1, frozen.rows).map(rowHead)}
              {frozen.columns > 0 && pane({ ...top, ...side })}
            </div>
          </div>
        )}
      </div>
      <p className="sr" role="status">
        {words.cellShows(anchorName, shownIn(active))}
      </p>
    </div>
  );
}

/** A chart over the cells. Its owner moves it, and pulls its corner. */
function Placed(props: {
  chart: SheetChart;
  /** It begins in rows that stay in sight, and covers them. */
  isOnTop: boolean;
  at: { top: number; left: number };
  spotAt(x: number, y: number): string;
  charts: Parameters<typeof Grid>[0]['charts'];
}) {
  const { chart, isOnTop, at, spotAt, charts } = props;
  const [move, setMove] = useState<{ what: 'place' | 'size'; x: number; y: number }>();
  const from = useRef({ x: 0, y: 0 });
  const isChosen = charts?.chosen === chart.id;
  const [dx, dy] = move ? [move.x, move.y] : [0, 0];
  const isSize = move?.what === 'size';
  const size = {
    width: Math.max(200, chart.width + (isSize ? dx : 0)),
    height: Math.max(140, chart.height + (isSize ? dy : 0)),
  };
  const where = {
    top: Math.max(0, at.top + (isSize ? 0 : dy)),
    left: Math.max(headWidth, at.left + (isSize ? 0 : dx)),
  };
  const begin = (what: 'place' | 'size') => (event: PointerEvent) => {
    if (!charts || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    charts.choose(chart.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    from.current = { x: event.clientX, y: event.clientY };
    setMove({ what, x: 0, y: 0 });
  };
  const handlers = {
    onPointerMove: (event: PointerEvent) =>
      move &&
      setMove({
        ...move,
        x: event.clientX - from.current.x,
        y: event.clientY - from.current.y,
      }),
    onPointerUp: () => {
      if (!move) return;
      setMove(undefined);
      if (Math.abs(move.x) + Math.abs(move.y) < 4) return;
      // Its corner is at the nearest cell.
      charts!.change({ ...chart, ...size, at: spotAt(where.left + 20, where.top + 12) });
    },
    onPointerCancel: () => setMove(undefined),
  };
  return (
    <div
      className={`sheet-chart ${isChosen ? 'chosen' : ''} ${charts ? 'can-move' : ''} ${isOnTop ? 'on-top' : ''}`}
      style={{ ...where, ...size }}
    >
      <div className="chart-body" onPointerDown={begin('place')} {...handlers}>
        <ChartView chart={{ ...chart, ...size }} />
      </div>
      {isChosen && (
        <>
          <div className="chart-tools">{charts.tools}</div>
          <span className="chart-corner" onPointerDown={begin('size')} {...handlers} />
        </>
      )}
    </div>
  );
}
