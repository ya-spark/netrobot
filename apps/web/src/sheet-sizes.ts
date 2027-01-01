import {
  cellName,
  columnName,
  type SheetChange,
  type SheetTab,
  shownIn,
  spotOf,
  usualHeight,
  usualSize,
  usualWidth,
} from '@netrobot/api';

/** As large as the letters in the cells are. */
const letters = 14;
/** What is left free at both sides of a cell. */
export const padding = 13;
let paper: CanvasRenderingContext2D | null | undefined;

export function wide(text: string, { bold, size = usualSize }: { bold?: boolean; size?: number }) {
  if (typeof document === 'undefined') return text.length * 8;
  paper ??= document.createElement('canvas').getContext('2d');
  if (!paper) return text.length * 8;
  paper.font = `${bold ? 650 : 400} ${(letters * size) / usualSize}px Inter, sans-serif`;
  return paper.measureText(text).width;
}

/** So wide that all words in it can be read. */
export function fitWidth(tab: SheetTab, column: string): number {
  let most = 0;
  for (const [name, cell] of Object.entries(tab.cells)) {
    if (name.replace(/\d+$/, '') !== column || cell.look?.wrap) continue;
    for (const line of shownIn(cell).split('\n'))
      most = Math.max(most, wide(line, cell.look ?? {}));
  }
  return most === 0 ? usualWidth : Math.max(32, Math.min(600, Math.ceil(most) + 18));
}

/** So high that all lines in the cells of a row can be read. */
export function fitHeight(tab: SheetTab, row: number): number {
  let most = usualHeight;
  for (const [name, cell] of Object.entries(tab.cells)) {
    const spot = spotOf(name)!;
    if (spot.row !== row) continue;
    const look = cell.look ?? {};
    const high = ((letters * (look.size ?? usualSize)) / usualSize) * 1.35;
    let lines = 1;
    if (look.wrap && !tab.merges?.some((merge) => merge.startsWith(`${cellName(spot)}:`))) {
      const room = (tab.widths?.[columnName(spot.column)] ?? usualWidth) - padding;
      lines = 0;
      for (const line of shownIn(cell).split('\n')) {
        let used = 0;
        lines++;
        for (const word of line.split(/(?<= )/)) {
          const size = wide(word, look);
          if (used > 0 && used + wide(word.trimEnd(), look) > room) {
            lines++;
            used = 0;
          }
          // A word that is longer than the cell is broken.
          lines += Math.max(0, Math.ceil(size / room) - 1);
          used = size > room ? size % room : used + size;
        }
      }
    }
    most = Math.max(most, Math.ceil(lines * high) + 9);
  }
  return Math.min(600, most);
}

/**
 * After a change, rows are as high as their words need. A row that someone made higher or lower
 * keeps that, unless words that could be read before would be cut.
 */
export const fitRows = (before: SheetTab, from: number, to: number) => (tab: SheetTab) => {
  const byRow = new Map<number, SheetTab['cells']>();
  const needs = new Set<number>();
  for (const [name, cell] of Object.entries(tab.cells)) {
    const { row } = spotOf(name)!;
    if (row < from || row > to) continue;
    if (!byRow.has(row)) byRow.set(row, {});
    byRow.get(row)![name] = cell;
    if (cell.look?.wrap || cell.look?.size) needs.add(row);
  }
  return [...needs].flatMap((row): SheetChange[] => {
    const now = tab.heights?.[row] ?? usualHeight;
    if (now === 0) return [];
    const cells = byRow.get(row)!;
    const height = fitHeight({ ...tab, cells }, row);
    const old = Object.fromEntries(
      Object.keys(cells).flatMap((name) =>
        before.cells[name] ? [[name, before.cells[name]]] : [],
      ),
    );
    const needed = fitHeight({ ...before, cells: old }, row);
    if (height === now || now < needed || (now > needed && height < now)) return [];
    return [{ do: 'height', tabId: tab.id, row, height: height === usualHeight ? null : height }];
  });
};
