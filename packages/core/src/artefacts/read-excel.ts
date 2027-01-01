import { randomUUID } from 'node:crypto';
import {
  around,
  cellName,
  type CellLook,
  type CellsRef,
  columnName,
  columnNumber,
  isDate,
  rangeName,
  rangeOf,
  type Sheet,
  type SheetCell,
  type SheetChart,
  type SheetName,
  type SheetTab,
  shifted,
  shownIn,
  type Spot,
  spotOf,
  usualSize,
} from '@netrobot/api';
import { calculating, cleanSheet, mostCells } from './sheet.js';
import { bad, type Files, links, read, unpacked } from './unpack.js';
import { at, every, type XmlNode } from './xml.js';

export interface FromExcel {
  content: Sheet;
  pictures: [];
  /** For the person, in plain words. */
  leftOut: string[];
}

const start = 'xl/workbook.xml';
/** The letters here are larger than in Excel, and so are the cells. */
export const scale = { width: 1.2, height: 28 / 15 };
/** Excel measures a width in letters. */
export const pixels = (width: number) => Math.round((width * 7 + 5) * scale.width);

const plain = (text: string) =>
  text
    .replace(/_x([\dA-F]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\r\n?/g, '\n');
/** The words in a cell, whose parts can look different. */
const wordsIn = (node: XmlNode | undefined) =>
  plain(
    (node?.children ?? [])
      .map((one) =>
        one.name === 't' ? one.text : one.name === 'r' ? (at(one, 't')?.text ?? '') : '',
      )
      .join(''),
  );
const isOn = (node: XmlNode | undefined) =>
  node !== undefined && !['0', 'false', 'none'].includes(node.attrs['val'] ?? '1');

/** The formats that Excel does not write down. */
const known: Record<number, string> = {
  ...{ 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00' },
  ...{ 5: '"$"#,##0', 6: '"$"#,##0;[Red]-"$"#,##0', 7: '"$"#,##0.00' },
  ...{ 8: '"$"#,##0.00;[Red]-"$"#,##0.00', 12: '# ?/?', 13: '# ??/??', 14: 'yyyy-mm-dd' },
  ...{ 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM' },
  ...{ 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm', 37: '#,##0;-#,##0' },
  ...{ 38: '#,##0;[Red]-#,##0', 39: '#,##0.00;-#,##0.00', 40: '#,##0.00;[Red]-#,##0.00' },
  ...{ 41: '#,##0', 42: '"$"#,##0', 43: '#,##0.00', 44: '"$"#,##0.00', 45: 'mm:ss' },
  ...{ 46: '[h]:mm:ss', 47: 'mm:ss', 48: '0.0E+0', 49: '@' },
};
/** Without what only says how Windows is set up, or how wide a space is. */
const format = (code: string) =>
  code
    .replace(/\[\$([^\]-]*)(?:-[^\]]*)?\]/g, (_, sign: string) => (sign ? `"${sign}"` : ''))
    .replace(/^([^;]*);@$/, '$1')
    .replace(/_./g, '')
    .replace(/\*./g, '')
    .trim();

/** The colours that files from long ago have only a number for. */
const oldColours =
  `000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff 000000 ffffff ff0000 00ff00
0000ff ffff00 ff00ff 00ffff 800000 008000 000080 808000 800080 008080 c0c0c0 808080
9999ff 993366 ffffcc ccffff 660066 ff8080 0066cc ccccff 000080 ff00ff ffff00 00ffff
800080 800000 008080 0000ff 00ccff ccffff ccffcc ffff99 99ccff ff99cc cc99ff ffcc99
3366ff 33cccc 99cc00 ffcc00 ff9900 ff6600 666699 969696 003366 339966 003300 333300
993300 993366 333399 333333`.split(/\s/);

/** With more white in it, or more black. */
function tinted(colour: string, tint: number): string {
  const parts = [1, 3, 5].map((from) => parseInt(colour.slice(from, from + 2), 16));
  const next = parts.map((part) => (tint < 0 ? part * (1 + tint) : part + (255 - part) * tint));
  return `#${next.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
}

/** What the numbers of looks in the cells stand for. */
function looksIn(files: Files, paths: { type: string; path: string }[]) {
  const file = (type: string) => paths.find((one) => one.type === type)?.path;
  const theme = file('theme');
  const scheme = theme ? every(read(files, theme), 'clrScheme')[0] : undefined;
  const themed = (scheme?.children ?? []).map(({ children: [one] }) => {
    const value = one?.name === 'sysClr' ? one.attrs['lastClr'] : one?.attrs['val'];
    return value && /^[\da-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : undefined;
  });
  // The file has the dark one of each pair first, and the cells count the light one first.
  const order = [1, 0, 3, 2];
  const colour = (node: XmlNode | undefined): string | undefined => {
    const { rgb, theme, indexed, tint = '0' } = node?.attrs ?? {};
    let found: string | undefined;
    if (rgb) found = `#${rgb.slice(-6).toLowerCase()}`;
    else if (theme !== undefined) found = themed[order[Number(theme)] ?? Number(theme)];
    else if (indexed !== undefined) found = `#${oldColours[Number(indexed)] ?? ''}`;
    return found && /^#[\da-f]{6}$/.test(found) ? tinted(found, Number(tint) || 0) : undefined;
  };
  const styles = file('styles');
  const sheet = styles ? at(read(files, styles), 'styleSheet') : undefined;
  const formats = new Map(
    (at(sheet, 'numFmts')?.children ?? []).map(({ attrs }) => [
      Number(attrs['numFmtId']),
      attrs['formatCode'] ?? '',
    ]),
  );
  const fonts = at(sheet, 'fonts')?.children ?? [];
  const sizeOf = (font: XmlNode | undefined) => Number(at(font, 'sz')?.attrs['val'] ?? usualSize);
  const usual = sizeOf(fonts[0]);
  const fills = at(sheet, 'fills')?.children ?? [];
  const borders = at(sheet, 'borders')?.children ?? [];
  return (at(sheet, 'cellXfs')?.children ?? []).map((xf): CellLook => {
    const number = Number(xf.attrs['numFmtId'] ?? 0);
    const code = format(formats.get(number) ?? known[number] ?? '');
    const font = fonts[Number(xf.attrs['fontId'] ?? 0)];
    const pattern = at(fills[Number(xf.attrs['fillId'] ?? 0)], 'patternFill');
    const border = borders[Number(xf.attrs['borderId'] ?? 0)];
    const align = at(xf, 'alignment')?.attrs ?? {};
    const color = colour(at(font, 'color'));
    const isSolid =
      pattern && !['none', 'gray125', undefined].includes(pattern.attrs['patternType']);
    const fill = isSolid ? colour(at(pattern, 'fgColor')) : undefined;
    const lines = (['top', 'right', 'bottom', 'left'] as const)
      .map((side) => {
        const style = at(border, side)?.attrs['style'];
        if (!style || style === 'none') return '';
        return /^(medium|thick|double)/.test(style) ? side[0]!.toUpperCase() : side[0]!;
      })
      .join('');
    const size = Math.round((sizeOf(font) / usual) * usualSize);
    const side = align['horizontal'];
    return {
      ...(code && !/^general$/i.test(code) && { format: code }),
      ...(isOn(at(font, 'b')) && { bold: true }),
      ...(isOn(at(font, 'i')) && { italic: true }),
      ...(isOn(at(font, 'u')) && { underline: true }),
      ...(isOn(at(font, 'strike')) && { strike: true }),
      ...(size !== usualSize && { size }),
      // Black is the usual one, which is white on a dark screen.
      ...(color && color !== '#000000' && (color !== '#ffffff' || fill) && { color }),
      ...(fill && { fill }),
      ...((side === 'left' || side === 'right') && { align: side }),
      ...((side === 'center' || side === 'centerContinuous') && { align: 'center' as const }),
      ...(['1', 'true'].includes(align['wrapText'] ?? '') && { wrap: true }),
      ...(lines && { lines }),
    };
  });
}

interface Table {
  name: string;
  tab: string;
  columns: string[];
  top: number;
  left: number;
  bottom: number;
  right: number;
  head: number;
  foot: number;
}

const quoted = (name: string) => `'${name.replaceAll("'", "''")}'`;
const fixed = ({ row, column }: Spot) => `$${columnName(column)}$${row}`;

/** Tables have names for their columns. The cells themselves do as well. */
function withoutTables(formula: string, tables: Table[], tab: string, { row, column }: Spot) {
  if (!formula.includes('[') || tables.length === 0) return formula;
  const own = tables.find(
    (one) =>
      one.tab === tab &&
      row >= one.top &&
      row <= one.bottom &&
      column >= one.left &&
      column <= one.right,
  );
  return formula.replace(
    /"(?:[^"]|"")*"|([\p{L}_\\][\p{L}\d_.]*)?\[((?:[^[\]]|\[(?:[^[\]']|'.)*\])*)\]/gu,
    (all, name: string | undefined, inside: string | undefined) => {
      if (inside === undefined) return all;
      const table = name
        ? tables.find((one) => one.name.toLowerCase() === name.toLowerCase())
        : own;
      if (!table) return all;
      const isHere = inside.trim().startsWith('@') || /#This Row/i.test(inside);
      const parts = inside.includes('[')
        ? [...inside.matchAll(/\[((?:[^[\]']|'.)*)\]/g)].map(([, part = '']) => part)
        : [inside.trim().replace(/^@/, '')];
      const names = parts
        .filter((part) => part && !part.startsWith('#'))
        .map((part) => part.replace(/'(.)/g, '$1').toLowerCase());
      const places = names.map((one) =>
        table.columns.findIndex((column) => column.toLowerCase() === one),
      );
      if (places.includes(-1)) return all;
      const left = table.left + (places[0] ?? 0);
      const right = places.length > 0 ? table.left + places.at(-1)! : table.right;
      const has = (word: string) => parts.some((part) => part.toLowerCase() === word);
      let [top, bottom] = [table.top + table.head, table.bottom - table.foot];
      if (isHere) [top, bottom] = [row, row];
      else if (has('#all')) [top, bottom] = [table.top, table.bottom];
      else if (has('#headers')) [top, bottom] = [table.top, has('#data') ? bottom : table.top];
      else if (has('#totals')) [top, bottom] = [has('#data') ? top : table.bottom, table.bottom];
      const before = table.tab === tab ? '' : `${quoted(table.tab)}!`;
      const from = fixed({ row: top, column: left });
      const to = fixed({ row: bottom, column: right });
      return `${before}${from === to ? from : `${from}:${to}`}`;
    },
  );
}

/** What Excel writes before functions that are newer than the file format. */
const plainFormula = (text: string) =>
  text.replace(/_xl(?:fn|ws|pm|udf)\./g, '').replace(/\bSINGLE\(([^()]*)\)/g, '$1');

type Ref = (formula: string | undefined) => CellsRef | undefined;

/** The charts on a tab, with the cells they show. */
function chartsIn(files: Files, path: string, tab: SheetTab, ref: Ref) {
  const near = links(files, path);
  const charts: SheetChart[] = [];
  let lost = 0;
  const anchors = every(read(files, path), 'graphicFrame').length;
  for (const anchor of [
    ...every(read(files, path), 'twoCellAnchor'),
    ...every(read(files, path), 'oneCellAnchor'),
  ]) {
    const chartId = every(anchor, 'chart')[0]?.attrs['r:id'];
    const file = near.find(({ id }) => id === chartId)?.path;
    if (!file) continue;
    const xml = read(files, file);
    const area = every(xml, 'plotArea')[0];
    const all = (area?.children ?? []).filter(({ name }) => /Chart$/.test(name));
    const [first] = all;
    const formula = (node: XmlNode | undefined) => every(node, 'f')[0]?.text;
    const series = all
      .flatMap(({ children }) => children.filter(({ name }) => name === 'ser'))
      .flatMap((one) => {
        const values = ref(formula(at(one, 'val') ?? at(one, 'yVal')));
        const name = ref(formula(at(one, 'tx')));
        return values ? [{ ...(name && { name }), values }] : [];
      });
    if (!first || series.length === 0) {
      lost++;
      continue;
    }
    const ser = at(first, 'ser');
    const labels = ref(formula(at(ser, 'cat') ?? at(ser, 'xVal')));
    const place = (name: string) => {
      const node = at(anchor, name);
      return {
        row: Number(at(node, 'row')?.text ?? 0) + 1,
        column: Number(at(node, 'col')?.text ?? 0) + 1,
      };
    };
    const [from, to] = [place('from'), place('to')];
    let [width, height] = [0, 0];
    for (let column = from.column; column < Math.min(to.column, from.column + 40); column++) {
      width += tab.widths?.[columnName(column)] ?? pixels(8.43);
    }
    for (let row = from.row; row < Math.min(to.row, from.row + 80); row++) {
      height += tab.heights?.[row] ?? 28;
    }
    charts.push({
      id: randomUUID(),
      type: /^(pie|doughnut|ofPie)/.test(first.name)
        ? 'pie'
        : /^(line|area|scatter)/.test(first.name)
          ? 'line'
          : 'bar',
      title: every(at(xml, 'chartSpace', 'chart', 'title'), 't')
        .map(({ text }) => text)
        .join(''),
      ...(labels && { labels }),
      series,
      at: cellName(from),
      width,
      height,
    });
  }
  return { charts, lost: lost + Math.max(0, anchors - charts.length - lost) };
}

/** Results that are never the same twice, or that only Excel can know. */
const changing = /\b(?:NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|CELL|INFO)\(/i;

/** Reads an Excel file: cells, formulas, looks, names, merged and frozen cells, and charts. */
export function readExcel(bytes: Uint8Array): FromExcel {
  const files = unpacked(bytes, 'Excel', start);
  const workbook = at(read(files, start), 'workbook');
  const main = links(files, start);
  const looks = looksIn(files, main);
  const shared = main.find(({ type }) => type === 'sharedStrings')?.path;
  const words = (shared ? at(read(files, shared), 'sst') : undefined)?.children.map(wordsIn) ?? [];
  const date1904 = ['1', 'true'].includes(at(workbook, 'workbookPr')?.attrs['date1904'] ?? '');
  const lost = new Set<string>();

  const pages = (at(workbook, 'sheets')?.children ?? []).flatMap(({ attrs }) => {
    const file = main.find(({ id }) => id === attrs['r:id']);
    if (!file || file.type !== 'worksheet') {
      lost.add('Tabs that are only a chart');
      return [];
    }
    if ((attrs['state'] ?? 'visible') !== 'visible')
      lost.add('That some tabs are hidden. They show here');
    return [{ id: randomUUID(), name: plain(attrs['name'] ?? ''), path: file.path }];
  });
  if (pages.length === 0) throw bad('There are no cells in that file.');
  const tables = pages.flatMap(({ name: tab, path }): Table[] =>
    links(files, path)
      .filter(({ type }) => type === 'table')
      .flatMap(({ path }) => {
        const table = at(read(files, path), 'table');
        const range = rangeOf(table?.attrs['ref'] ?? '');
        if (!table || !range) return [];
        const { attrs } = table;
        return [
          {
            ...range,
            ...{ tab, name: attrs['displayName'] ?? attrs['name'] ?? '' },
            columns: (at(table, 'tableColumns')?.children ?? []).map(({ attrs }) =>
              plain(attrs['name'] ?? ''),
            ),
            head: Number(attrs['headerRowCount'] ?? 1),
            foot: Number(attrs['totalsRowCount'] ?? 0),
          },
        ];
      }),
  );

  const ref: Ref = (formula) => {
    const [, one, two, cells] =
      /^(?:'((?:[^']|'')+)'|([^'!]+))!([$A-Z\d:]+)$/.exec(formula ?? '') ?? [];
    const name = one?.replaceAll("''", "'") ?? two;
    const page = pages.find((page) => page.name === name);
    const range = rangeOf(cells ?? '');
    return page && range && { tabId: page.id, cells: rangeName(range) };
  };

  /** What Excel worked out, for each formula. */
  const results: { tab: number; name: string; text: string; type: string; isMany: boolean }[] = [];
  let count = 0;
  const tabs = pages.map(({ id, name, path }, index): SheetTab => {
    const sheet = at(read(files, path), 'worksheet');
    const tab: SheetTab = { id, name, cells: {} };
    const has = (name: string) => at(sheet, name) !== undefined;
    if (has('conditionalFormatting')) lost.add('Colours that depend on the numbers');
    if (has('dataValidations')) lost.add('Lists to choose from in a cell');
    if (has('hyperlinks')) lost.add('Links in cells. Their words are here');
    if (has('sheetProtection')) lost.add('Protection of cells');

    const size = at(sheet, 'sheetFormatPr')?.attrs ?? {};
    const usualHeight = Number(size['defaultRowHeight'] ?? 15) || 15;
    const widths: Record<string, number> = {};
    for (const { attrs } of at(sheet, 'cols')?.children ?? []) {
      const [min, max] = [Number(attrs['min']), Math.min(Number(attrs['max']), 200)];
      const isHidden = ['1', 'true'].includes(attrs['hidden'] ?? '');
      for (let column = min; column <= max; column++) {
        widths[columnName(column)] = isHidden
          ? 0
          : Math.max(12, Math.min(1000, pixels(Number(attrs['width'] ?? 8.43))));
      }
    }
    const heights: Record<string, number> = {};
    /** Formulas that several cells share, with the cell that has it in full. */
    const sharing = new Map<string, { formula: string; spot: Spot }>();
    /** Cells that one formula fills. */
    const filled: string[] = [];
    let last = 1;
    let row = 0;
    for (const line of at(sheet, 'sheetData')?.children ?? []) {
      row = Number(line.attrs['r'] ?? row + 1);
      const height = Number(line.attrs['ht'] ?? usualHeight);
      if (['1', 'true'].includes(line.attrs['hidden'] ?? '')) heights[row] = 0;
      else if (Math.abs(height - usualHeight) > 1) {
        heights[row] = Math.max(12, Math.min(1000, Math.round(height * scale.height)));
      }
      let column = 0;
      for (const one of line.children) {
        const spot = one.attrs['r'] ? spotOf(one.attrs['r']) : { row, column: column + 1 };
        if (!spot) {
          lost.add('Cells far to the right or far below');
          continue;
        }
        column = spot.column;
        const name = cellName(spot);
        const look = looks[Number(one.attrs['s'] ?? 0)] ?? {};
        const type = one.attrs['t'] ?? 'n';
        const value = at(one, 'v')?.text;
        const f = at(one, 'f');
        const cell: SheetCell = Object.keys(look).length > 0 ? { look } : {};
        let text = value ?? '';
        if (type === 's') text = words[Number(value)] ?? '';
        else if (type === 'inlineStr') text = wordsIn(at(one, 'is'));
        else if (type === 'str') text = plain(text);
        else if (type === 'b' && value) text = value === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'd' && value) text = value.replace('T', ' ').replace(/\.\d+$|Z$/, '');
        else if (type === 'n' && value && date1904 && isDate(look.format)) {
          text = String(Number(value) + 1462);
        }
        if (f) {
          let formula = f.text && `=${plainFormula(f.text)}`;
          if (f.attrs['t'] === 'shared') {
            const key = f.attrs['si'] ?? '';
            const first = sharing.get(key);
            if (formula) sharing.set(key, { formula, spot });
            else if (first) {
              const { row, column } = first.spot;
              formula = shifted(first.formula, spot.row - row, spot.column - column);
            }
          }
          if (f.attrs['t'] === 'array' && f.attrs['ref']?.includes(':'))
            filled.push(f.attrs['ref']);
          // A table of what-ifs has no formula of its own.
          if (formula && f.attrs['t'] !== 'dataTable') {
            cell.in = withoutTables(formula, tables, pages[index]!.name, spot);
            results.push({ tab: index, name, text, type, isMany: f.attrs['t'] === 'array' });
          } else if (text) cell.in = text;
        } else if (text !== '') {
          const isWords = type === 's' || type === 'inlineStr' || type === 'str';
          // What looks like a number or a formula and is words stays words.
          cell.in = isWords && /^[\s=+\-'$€£₹.\d(#]|^(true|false)$/i.test(text) ? `'${text}` : text;
        }
        if (cell.in === undefined && !look.fill && !look.lines) continue;
        tab.cells[name] = cell;
        last = Math.max(last, spot.column);
        if (++count > mostCells) {
          throw bad(`It has more than ${mostCells.toLocaleString('en')} cells, which is too many.`);
        }
      }
    }
    for (const ref of filled) {
      const range = rangeOf(ref);
      const anchor = range && cellName({ row: range.top, column: range.left });
      for (const name of Object.keys(tab.cells)) {
        const spot = spotOf(name)!;
        const isInside =
          range &&
          name !== anchor &&
          spot.row >= range.top &&
          spot.row <= range.bottom &&
          spot.column >= range.left &&
          spot.column <= range.right;
        if (isInside && !tab.cells[name]!.in?.startsWith('=')) delete tab.cells[name]!.in;
      }
    }
    const usualWidth = pixels(
      Number(size['defaultColWidth'] ?? size['baseColWidth'] ?? 8.43) || 8.43,
    );
    for (let column = 1; column <= last; column++) widths[columnName(column)] ??= usualWidth;
    // Of columns at the end that are all alike, nobody sees the width.
    tab.widths = Object.fromEntries(
      Object.entries(widths).filter(([name]) => columnNumber(name) <= last + 20),
    );
    tab.heights = heights;
    tab.merges = (at(sheet, 'mergeCells')?.children ?? []).map(({ attrs }) => attrs['ref'] ?? '');
    const pane = every(at(sheet, 'sheetViews'), 'pane')[0]?.attrs ?? {};
    if (pane['state']?.startsWith('frozen')) {
      tab.frozen = { rows: Number(pane['ySplit'] ?? 0), columns: Number(pane['xSplit'] ?? 0) };
    }
    for (const { type, path: file } of links(files, path)) {
      if (type === 'comments' || type === 'threadedComment') lost.add('Comments');
      if (type === 'pivotTable') lost.add('Pivot tables. Their numbers are here as they were');
      if (type !== 'drawing') continue;
      const drawing = read(files, file);
      if (every(drawing, 'pic').length > 0) lost.add('Pictures');
      if (every(drawing, 'sp').some((shape) => at(shape, 'txBody')))
        lost.add('Shapes and text boxes');
      const { charts, lost: without } = chartsIn(files, file, tab, ref);
      tab.charts = charts;
      if (without > 0) lost.add('Charts of a kind that is not known here');
    }
    return tab;
  });
  if (Object.keys(files).some((name) => name.endsWith('vbaProject.bin'))) lost.add('Macros');

  const names = (at(workbook, 'definedNames')?.children ?? []).flatMap((one): SheetName[] => {
    const name = one.attrs['name'] ?? '';
    if (name.startsWith('_xl') || one.text.includes('#REF!') || one.text.includes('[')) return [];
    const tabId = one.attrs['localSheetId'] && pages[Number(one.attrs['localSheetId'])]?.id;
    return [{ name, formula: plainFormula(one.text), ...(tabId && { tabId }) }];
  });

  const { sheet, kept, other } = checked(
    cleanSheet({ tabs, names }),
    results.map((one) => ({ ...one, tabId: pages[one.tab]!.id })),
  );
  if (kept.length > 0) {
    lost.add(`Formulas that are not known here. Their last result stays: ${some(kept)}`);
  }
  if (other.length > 0) {
    lost.add(`The same result as in Excel for some formulas. Please check ${some(other)}`);
  }
  return { content: sheet, pictures: [], leftOut: [...lost] };
}

const some = (all: string[]) =>
  all.length > 8 ? `${all.slice(0, 8).join(', ')} and ${all.length - 8} more` : all.join(', ');

interface Result {
  /** It fills more cells than its own. */
  isMany: boolean;
  tabId: string;
  name: string;
  text: string;
  type: string;
}

/** Where a formula gives one result, a range in it means its cell in the same row or column. */
const crossed = (formula: string, { row, column }: Spot) =>
  formula.replace(
    /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\w.$:])(\$?)([A-Z]{1,3})?(\$?)(\d+)?:(\$?)([A-Z]{1,3})?(\$?)(\d+)?(?![\w.(:])/g,
    (all, c1 = '', a = '', r1 = '', b = '', _, c = '', __, d = '') => {
      if ((!a && !b) || !a !== !c || !b !== !d) return all as string;
      const [left, right] = a ? [columnNumber(a as string), columnNumber(c as string)] : [1, 1e6];
      const [top, bottom] = b ? [Number(b), Number(d)] : [1, 1e7];
      const at = { row, column };
      if (left === right) at.column = left;
      else if (column < left || column > right) return all as string;
      if (top === bottom) at.row = top;
      else if (row < top || row > bottom) return all as string;
      // In a block of both there is no such cell.
      if (a && b && left !== right && top !== bottom) return all as string;
      return `${c1}${columnName(at.column)}${r1}${at.row}`;
    },
  );

/** Files of before Excel could fill many cells with one formula do not mean that. */
function withoutFilling(sheet: Sheet, results: Result[]): Sheet {
  const next = calculating((calculator) =>
    sheet.tabs.map((tab) => {
      const fills = calculator.filling(sheet, tab.id);
      const cells = { ...tab.cells };
      for (const { tabId, name, isMany } of results) {
        const cell = tabId === tab.id && !isMany ? cells[name] : undefined;
        if (!cell?.in || !(fills.has(name) || cell.out === '#SPILL!')) continue;
        cells[name] = { ...cell, in: crossed(cell.in, spotOf(name)!) };
      }
      return { ...tab, cells };
    }),
  );
  const isNew = next.some(({ cells }, at) =>
    Object.keys(cells).some((name) => cells[name]!.in !== sheet.tabs[at]!.cells[name]?.in),
  );
  return isNew ? cleanSheet({ ...sheet, tabs: next }) : sheet;
}

/** Compares with what Excel worked out. What cannot be calculated here keeps its last result. */
function checked(given: Sheet, results: Result[]) {
  let sheet = withoutFilling(given, results);
  const cellOf = ({ tabId, name }: Result) =>
    sheet.tabs.find(({ id }) => id === tabId)?.cells[name];
  const called = ({ tabId, name }: Result) =>
    sheet.tabs.length > 1 ? `${sheet.tabs.find(({ id }) => id === tabId)!.name}!${name}` : name;
  // A file that no program calculated has no results.
  const known = results.filter(({ text, type }) => text !== '' || type === 'str');
  const wrong = known.filter((one) => cellOf(one)?.is === 'error' && one.type !== 'e');
  // Only the first wrong ones: those that only use them are right again after that.
  const isFirst = (one: Result) => {
    const typed = cellOf(one)?.in ?? '';
    return !wrong.some(
      (two) => two !== one && two.tabId === one.tabId && usesCell(typed, two.name),
    );
  };
  const kept: string[] = [];
  for (let left = wrong, round = 0; left.length > 0 && round < 20; round++) {
    const first = round === 19 ? left : left.filter(isFirst);
    const now = first.length > 0 ? first : left;
    for (const one of now) kept.push(called(one));
    sheet = cleanSheet({
      ...sheet,
      tabs: sheet.tabs.map((tab) => ({
        ...tab,
        cells: {
          ...tab.cells,
          ...Object.fromEntries(
            now
              .filter(({ tabId }) => tabId === tab.id)
              .map(({ name, text, type }) => [
                name,
                { ...tab.cells[name], in: type === 'str' ? `'${text}` : text },
              ]),
          ),
        },
      })),
    });
    left = left.filter((one) => !now.includes(one) && cellOf(one)?.is === 'error');
  }
  const other: string[] = [];
  for (const { id, cells } of sheet.tabs) {
    const numbers = known.filter(
      ({ tabId, name, type }) =>
        tabId === id &&
        type === 'n' &&
        cells[name]?.in?.startsWith('=') &&
        !changing.test(cells[name].in),
    );
    const values = calculating((calculator) =>
      calculator.values(
        sheet,
        id,
        numbers.map(({ name }) => name),
      ),
    );
    for (const [at, one] of numbers.entries()) {
      const [is, was] = [values[at], Number(one.text)];
      if (is === undefined ? shownIn(cells[one.name]) !== '' : !isSame(is, was)) {
        other.push(called(one));
      }
    }
  }
  return { sheet, kept, other };
}

const isSame = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-9 + 1e-8 * Math.max(Math.abs(a), Math.abs(b));

/** Whether a formula looks at this cell, in its own tab. */
function usesCell(formula: string, name: string): boolean {
  const spot = spotOf(name)!;
  return [...formula.matchAll(/(?<![\w!$])\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?/g)].some(
    ([text]) => {
      const range = rangeOf(text.replaceAll('$', ''));
      const one = around(spot, spot);
      return (
        range !== undefined &&
        range.top <= one.top &&
        range.bottom >= one.top &&
        range.left <= one.left &&
        range.right >= one.left
      );
    },
  );
}

/** A table of text, as many programs save it. */
export function readCsv(bytes: Uint8Array): FromExcel {
  const text = decodedText(bytes)
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n');
  const [line = ''] = text.split('\n', 1);
  const counts = [',', ';', '\t'].map((sign) => line.split(sign).length);
  const sign = [',', ';', '\t'][counts.indexOf(Math.max(...counts))]!;
  const cells: Record<string, SheetCell> = {};
  let spot: Spot = { row: 1, column: 1 };
  let typed = '';
  let isQuoted = false;
  let count = 0;
  const keep = () => {
    if (typed !== '') {
      if (++count > mostCells) {
        throw bad(`It has more than ${mostCells.toLocaleString('en')} cells, which is too many.`);
      }
      // A formula from somewhere else is not run, and "007" is not 7.
      const isWords = /^[=+@']|^-\D|^0\d/.test(typed);
      cells[cellName(spot)] = { in: isWords ? `'${typed}` : typed };
    }
    typed = '';
  };
  for (let at = 0; at < text.length; at++) {
    const letter = text[at]!;
    if (isQuoted) {
      if (letter !== '"') typed += letter;
      else if (text[at + 1] === '"') {
        typed += '"';
        at++;
      } else isQuoted = false;
    } else if (letter === '"' && typed === '') isQuoted = true;
    else if (letter === sign || letter === '\n') {
      keep();
      spot =
        letter === '\n'
          ? { row: spot.row + 1, column: 1 }
          : { row: spot.row, column: spot.column + 1 };
    } else typed += letter;
  }
  keep();
  return {
    content: cleanSheet({ tabs: [{ name: 'Sheet1', cells }] }),
    pictures: [],
    leftOut: [],
  };
}

/** Old programs do not write UTF-8. */
function decodedText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
