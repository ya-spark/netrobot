import {
  around,
  cellName,
  type CellRange,
  columnName,
  mostColumns,
  mostRows,
  rangeOf,
  type SheetCell,
  type SheetTab,
  shownIn,
  type Spot,
  spotOf,
  usedRange,
  usualWidth,
} from '@netrobot/api';
import {
  type PointerEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { words } from './words.js';

export const rowHeight = 28;
const headWidth = 46;
/** Drawn beyond the edges, so that nothing is empty while it moves. */
const beyond = 6;

/** Where the first cell was pressed, and where the other end is. */
export interface Selection {
  anchor: Spot;
  end: Spot;
}
export const chosenRange = ({ anchor, end }: Selection) => around(anchor, end);

/** As many rows and columns as there are, with room to go on. */
export function sizeOf(tab: SheetTab, room = true) {
  const used = usedRange(tab);
  return {
    rows: Math.min(mostRows, room ? Math.max(100, (used?.bottom ?? 0) + 50) : (used?.bottom ?? 1)),
    columns: Math.min(
      mostColumns,
      room ? Math.max(26, (used?.right ?? 0) + 8) : (used?.right ?? 1),
    ),
  };
}

/** What a cell is like on the screen. */
export const lookOf = ({ is, look }: SheetCell) =>
  [
    `to-${look?.align ?? (is === 'number' ? 'right' : is ? 'center' : 'left')}`,
    look?.bold && 'bold',
    look?.italic && 'italic',
    is === 'error' && 'wrong',
  ]
    .filter(Boolean)
    .join(' ');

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
  onOpen?(): void;
}) {
  const { tab, room = true, selection, select, marked = [], editor, resize, onOpen } = props;
  const { rows, columns } = useMemo(() => sizeOf(tab, room), [tab, room]);
  const [pulled, setPulled] = useState<{ column: number; width: number }>();
  /** Where each column begins, and where the last one ends. */
  const lefts = useMemo(() => {
    const all = [0, 0];
    for (let column = 1; column <= columns; column++) {
      const width =
        pulled?.column === column ? pulled.width : (tab.widths?.[columnName(column)] ?? usualWidth);
      all.push(all[column]! + width);
    }
    return all;
  }, [tab.widths, columns, pulled]);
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

  // The end of what is chosen stays in sight.
  const { row: endRow, column: endColumn } = selection.end;
  const follow = useEffectEvent(() => {
    const now = box.current!;
    const top = (endRow - 1) * rowHeight;
    const [left = 0, right = 0] = [lefts[endColumn], lefts[endColumn + 1]];
    const [high, wide] = [now.clientHeight - rowHeight, now.clientWidth - headWidth];
    // A whole column or row ends out of sight, and nobody means its end.
    const whole = chosenRange(selection);
    const isColumn = whole.top === 1 && whole.bottom === rows;
    const isRow = whole.left === 1 && whole.right === columns;
    if (!isColumn && top < now.scrollTop) now.scrollTop = top;
    else if (!isColumn && top + rowHeight > now.scrollTop + high)
      now.scrollTop = top + rowHeight - high;
    if (isRow) return;
    if (left < now.scrollLeft) now.scrollLeft = left;
    else if (right > now.scrollLeft + wide) now.scrollLeft = Math.min(left, right - wide);
  });
  useEffect(() => follow(), [endRow, endColumn, tab.id]);

  const firstRow = Math.max(1, Math.floor(view.top / rowHeight) - beyond);
  const lastRow = Math.min(rows, Math.ceil((view.top + view.height) / rowHeight) + beyond);
  const firstColumn = Math.max(1, lefts.findIndex((left, at) => at > 1 && left > view.left) - 2);
  const pastEnd = lefts.findIndex((left, at) => at > 1 && left > view.left + view.width);
  const lastColumn = pastEnd === -1 ? columns : Math.min(columns, pastEnd + 1);

  const place = ({ top, left, bottom, right }: CellRange) => ({
    top: (top - 1) * rowHeight,
    left: headWidth + (lefts[left] ?? 0),
    width: (lefts[Math.min(right, columns) + 1] ?? 0) - (lefts[left] ?? 0),
    height: (bottom - top + 1) * rowHeight,
  });
  const spotAt = (event: PointerEvent): Spot => {
    const { left, top } = body.current!.getBoundingClientRect();
    const x = event.clientX - left - headWidth;
    const past = lefts.findIndex((left, at) => at > 1 && left > x);
    const row = Math.floor((event.clientY - top) / rowHeight) + 1;
    return {
      row: Math.max(1, Math.min(rows, row)),
      column: past === -1 ? columns : Math.max(1, past - 1),
    };
  };
  const [drags, setDrags] = useState(false);
  const press = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('input, textarea, button')) return;
    // The field that takes what is typed keeps the cursor.
    event.preventDefault();
    const spot = spotAt(event);
    const side = (event.target as Element).closest('.grid-side');
    const end = side ? { row: spot.row, column: columns } : spot;
    const from = side ? { row: spot.row, column: 1 } : spot;
    select({ anchor: event.shiftKey ? selection.anchor : from, end }, 'press');
    if (event.pointerType !== 'mouse') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrags(true);
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (!drags) return;
    const end = spotAt(event);
    if (end.row !== endRow || end.column !== endColumn) {
      select({ anchor: selection.anchor, end }, 'drag');
    }
  };

  const range = chosenRange(selection);
  const cells: ReactNode[] = [];
  for (let row = firstRow; row <= lastRow; row++) {
    // Words that are longer than their cell go on over empty ones, also from out of sight.
    for (let column = Math.max(1, firstColumn - 4); column <= lastColumn; column++) {
      const name = cellName({ row, column });
      const cell = tab.cells[name];
      const text = shownIn(cell);
      if (!cell || text === '') continue;
      let right = column;
      if (!cell.is && (cell.look?.align ?? 'left') === 'left') {
        while (right < lastColumn && right < column + 8) {
          if (shownIn(tab.cells[cellName({ row, column: right + 1 })]) !== '') break;
          right++;
        }
      }
      cells.push(
        <div
          key={name}
          className={`cell ${lookOf(cell)}`}
          style={place({ top: row, left: column, bottom: row, right })}
          title={cell.is === 'error' ? words.sheetProblem(text) : undefined}
          data-cell={name}
        >
          <span>{text}</span>
        </div>,
      );
    }
  }
  const visibleColumns = Array.from(
    { length: lastColumn - firstColumn + 1 },
    (_, at) => firstColumn + at,
  );
  const visibleRows = Array.from({ length: lastRow - firstRow + 1 }, (_, at) => firstRow + at);
  const total = { width: headWidth + lefts[columns + 1]!, height: rows * rowHeight };
  const active = tab.cells[cellName(selection.anchor)];
  return (
    <div className="grid" ref={box}>
      <div className="grid-top" style={{ width: total.width }}>
        <button
          type="button"
          className="corner"
          aria-label={words.allCells}
          title={words.allCells}
          tabIndex={-1}
          onClick={() =>
            select(
              {
                anchor: { row: 1, column: 1 },
                end: spotOf(lastUsed(tab)) ?? { row: 1, column: 1 },
              },
              'press',
            )
          }
        />
        {visibleColumns.map((column) => (
          <div
            key={column}
            className={
              column >= range.left && column <= range.right ? 'grid-head chosen' : 'grid-head'
            }
            style={{
              left: headWidth + lefts[column]!,
              width: lefts[column + 1]! - lefts[column]!,
            }}
            onPointerDown={(event) => {
              if ((event.target as Element).closest('.pull')) return;
              event.preventDefault();
              select(
                {
                  anchor: event.shiftKey ? { ...selection.anchor, row: 1 } : { row: 1, column },
                  end: { row: rows, column },
                },
                'press',
              );
            }}
          >
            {columnName(column)}
            {resize && (
              <span
                className="pull"
                title={words.pullColumn}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setPulled({ column, width: lefts[column + 1]! - lefts[column]! });
                }}
                onPointerMove={(event) => {
                  if (pulled?.column !== column) return;
                  const edge = event.currentTarget.parentElement!.getBoundingClientRect().left;
                  setPulled({ column, width: Math.max(24, Math.min(900, event.clientX - edge)) });
                }}
                onPointerUp={() => {
                  if (pulled) resize(columnName(pulled.column), Math.round(pulled.width));
                  setPulled(undefined);
                }}
              />
            )}
          </div>
        ))}
      </div>
      <div
        className="grid-body"
        ref={body}
        style={total}
        onPointerDown={press}
        onPointerMove={drag}
        onPointerUp={() => setDrags(false)}
        onPointerCancel={() => setDrags(false)}
        onDoubleClick={onOpen}
      >
        <div className="grid-side" style={{ height: total.height }}>
          {visibleRows.map((row) => (
            <div
              key={row}
              className={row >= range.top && row <= range.bottom ? 'grid-head chosen' : 'grid-head'}
              style={{ top: (row - 1) * rowHeight }}
            >
              {row}
            </div>
          ))}
        </div>
        {visibleRows.map((row) => (
          <i key={row} className="line across" style={{ top: row * rowHeight - 1 }} />
        ))}
        {visibleColumns.map((column) => (
          <i
            key={column}
            className="line down"
            style={{ left: headWidth + lefts[column + 1]! - 1 }}
          />
        ))}
        {cells}
        {marked.map(({ cells, className, onPress, label }, at) => {
          const range = rangeOf(cells);
          if (!range) return null;
          return onPress ? (
            <button
              key={at}
              type="button"
              className={`marked ${className}`}
              style={place({ ...range, bottom: range.top, left: range.right })}
              aria-label={label}
              title={label}
              onClick={onPress}
            />
          ) : (
            <span key={at} className={`marked ${className}`} style={place(range)} />
          );
        })}
        <span className="chosen-cells" style={place(range)} />
        <div
          className="active-cell"
          style={place(around(selection.anchor, selection.anchor))}
          role="status"
          aria-label={words.cellShows(cellName(selection.anchor), shownIn(active))}
        >
          {editor}
        </div>
      </div>
    </div>
  );
}

function lastUsed(tab: SheetTab): string {
  const used = usedRange(tab);
  return used ? cellName({ row: used.bottom, column: used.right }) : 'A1';
}
