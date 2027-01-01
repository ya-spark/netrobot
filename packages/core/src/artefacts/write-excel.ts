import {
  cellName,
  type CellLook,
  type Sheet,
  type SheetCell,
  type SheetChart,
  type SheetTab,
  shownIn,
  spotOf,
  usualHeight,
  usualSize,
  usualWidth,
} from '@netrobot/api';
import { strToU8, zipSync } from 'fflate';
import { scale } from './read-excel.js';
import { calculating } from './sheet.js';

const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packaged = 'http://schemas.openxmlformats.org/package/2006';
const drawn = 'http://schemas.openxmlformats.org/drawingml/2006';

const safe = (text: string) =>
  text
    // Excel does not open a file with these in it.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const argb = (colour: string) => `FF${colour.slice(1).toUpperCase()}`;

/** Each thing only once, with its number. */
class Once {
  readonly all: string[];
  private readonly places = new Map<string, number>();
  constructor(...first: string[]) {
    this.all = [];
    for (const one of first) this.at(one);
  }
  at(xml: string): number {
    const there = this.places.get(xml);
    if (there !== undefined) return there;
    this.places.set(xml, this.all.length);
    this.all.push(xml);
    return this.all.length - 1;
  }
}

class Looks {
  private readonly formats = new Once();
  private readonly fonts = new Once(this.font({}));
  private readonly fills = new Once(
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  );
  private readonly borders = new Once(this.border(''));
  private readonly cells = new Once(this.xf({}));

  private font({ bold, italic, underline, strike, size = usualSize, color }: CellLook) {
    return `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}${strike ? '<strike/>' : ''}${
      underline ? '<u/>' : ''
    }<sz val="${size}"/><color ${color ? `rgb="${argb(color)}"` : 'theme="1"'}/><name val="Calibri"/><family val="2"/></font>`;
  }

  private border(lines: string) {
    const side = (name: string) => {
      const letter = [...lines].find((one) => one.toLowerCase() === name[0]);
      if (!letter) return `<${name}/>`;
      const style = letter === name[0] ? 'thin' : 'medium';
      return `<${name} style="${style}"><color auto="1"/></${name}>`;
    };
    return `<border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border>`;
  }

  private xf(look: CellLook) {
    const { format, fill, align, wrap, lines = '' } = look;
    const number = format ? 164 + this.formats.at(safe(format)) : 0;
    const back = fill
      ? this.fills.at(
          `<fill><patternFill patternType="solid"><fgColor rgb="${argb(fill)}"/><bgColor indexed="64"/></patternFill></fill>`,
        )
      : 0;
    const placed = `${align ? ` horizontal="${align}"` : ''}${wrap ? ' wrapText="1"' : ''}`;
    return `<xf numFmtId="${number}" fontId="${this.fonts.at(this.font(look))}" fillId="${back}" borderId="${this.borders.at(
      this.border(lines),
    )}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"${placed}/></xf>`;
  }

  of(look: CellLook | undefined): number {
    return this.cells.at(this.xf(look ?? {}));
  }

  xml(): string {
    const list = (name: string, { all }: Once) =>
      `<${name} count="${all.length}">${all.join('')}</${name}>`;
    const formats = new Once(
      ...this.formats.all.map(
        (code, at) => `<numFmt numFmtId="${164 + at}" formatCode="${code}"/>`,
      ),
    );
    return `${head}<styleSheet xmlns="${main}">${formats.all.length > 0 ? list('numFmts', formats) : ''}${list('fonts', this.fonts)}${list('fills', this.fills)}${list('borders', this.borders)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${list('cellXfs', this.cells)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
}

/** Functions that came after the file format. Excel knows them by a longer name. */
const newer =
  /(?<![\w.])(ACOT|ACOTH|AGGREGATE|ARABIC|BASE|BYCOL|BYROW|CEILING\.MATH|CHOOSECOLS|CHOOSEROWS|COMBINA|CONCAT|DAYS|DECIMAL|DROP|EXPAND|FLOOR\.MATH|FORECAST\.LINEAR|FORMULATEXT|HSTACK|IFNA|IFS|ISFORMULA|ISOWEEKNUM|LAMBDA|LET|MAKEARRAY|MAP|MAXIFS|MINIFS|MODE\.SNGL|NUMBERVALUE|PDURATION|PERCENTILE\.(?:INC|EXC)|QUARTILE\.(?:INC|EXC)|RANDARRAY|RANK\.(?:EQ|AVG)|REDUCE|RRI|SCAN|SEQUENCE|SHEET|SHEETS|SORTBY|STDEV\.[PS]|SWITCH|TAKE|TEXTAFTER|TEXTBEFORE|TEXTJOIN|TEXTSPLIT|TOCOL|TOROW|UNICHAR|UNICODE|UNIQUE|VAR\.[PS]|VSTACK|WRAPCOLS|WRAPROWS|XLOOKUP|XMATCH|XOR)(?=\()/gi;
const forExcel = (formula: string) =>
  formula
    .slice(1)
    .split(/("(?:[^"]|"")*")/)
    .map((part, at) =>
      at % 2 === 1
        ? part
        : part
            .replace(newer, '_xlfn.$1')
            .replace(/(?<![\w.])(FILTER|SORT)(?=\()/gi, '_xlfn._xlws.$1'),
    )
    .join('');

const quoted = (name: string) => `'${name.replaceAll("'", "''")}'`;
const fixed = (cells: string) => cells.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');

/** The cells of a tab. Numbers are written as they are, whatever they look like. */
function cellsOf(
  tab: SheetTab,
  values: Map<string, number | undefined>,
  fills: Map<string, string>,
  looks: Looks,
): string {
  const rows = new Map<number, { column: number; xml: string }[]>();
  for (const [name, cell] of Object.entries(tab.cells)) {
    const { row, column } = spotOf(name)!;
    const style = looks.of(cell.look);
    const one = { column, xml: cellXml(name, cell, style, values.get(name), fills.get(name)) };
    const there = rows.get(row);
    if (there) there.push(one);
    else rows.set(row, [one]);
  }
  for (const name of Object.keys(tab.heights ?? {})) {
    if (!rows.has(Number(name))) rows.set(Number(name), []);
  }
  return [...rows]
    .sort(([a], [b]) => a - b)
    .map(([row, cells]) => {
      const height = tab.heights?.[row];
      const size =
        height === undefined
          ? ''
          : height === 0
            ? ' hidden="1"'
            : ` ht="${(height / scale.height).toFixed(2)}" customHeight="1"`;
      const inside = cells
        .sort((a, b) => a.column - b.column)
        .map(({ xml }) => xml)
        .join('');
      return `<row r="${row}"${size}>${inside}</row>`;
    })
    .join('');
}

function cellXml(
  name: string,
  cell: SheetCell,
  style: number,
  value: number | undefined,
  fills: string | undefined,
): string {
  const { in: typed, is } = cell;
  const shown = shownIn(cell);
  const open = `<c r="${name}" s="${style}"`;
  const formula = typed?.startsWith('=')
    ? fills
      ? `<f t="array" ref="${fills}">${safe(forExcel(typed))}</f>`
      : `<f>${safe(forExcel(typed))}</f>`
    : '';
  if (is === 'number' && value !== undefined) return `${open}>${formula}<v>${value}</v></c>`;
  if (is === 'yesno') return `${open} t="b">${formula}<v>${shown === 'TRUE' ? 1 : 0}</v></c>`;
  if (is === 'error') {
    const text = /^#(?:DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!|SPILL!)$/.test(shown)
      ? shown
      : '#VALUE!';
    return `${open} t="e">${formula}<v>${text}</v></c>`;
  }
  if (formula) return `${open} t="str">${formula}<v>${safe(shown)}</v></c>`;
  if (shown === '') return `${open}/>`;
  return `${open} t="inlineStr"><is><t xml:space="preserve">${safe(shown)}</t></is></c>`;
}

const chartColours = [
  '2563EB',
  'D97706',
  '059669',
  'DB2777',
  '7C3AED',
  '0891B2',
  '65A30D',
  'DC2626',
];

function chartXml({ type, title, labels, series, data }: SheetChart, sheet: Sheet): string {
  const ref = ({ tabId, cells }: { tabId: string; cells: string }) =>
    safe(`${quoted(sheet.tabs.find(({ id }) => id === tabId)?.name ?? '')}!${fixed(cells)}`);
  const points = (all: (string | number)[]) =>
    `<c:ptCount val="${all.length}"/>${all.map((one, at) => `<c:pt idx="${at}"><c:v>${safe(String(one))}</c:v></c:pt>`).join('')}`;
  const fill = (at: number) =>
    `<a:solidFill><a:srgbClr val="${chartColours[at % chartColours.length]}"/></a:solidFill>`;
  const look = (at: number) =>
    type === 'line'
      ? `<c:spPr><a:ln w="28575" cap="rnd">${fill(at)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>`
      : type === 'bar'
        ? `<c:spPr>${fill(at)}</c:spPr><c:invertIfNegative val="0"/>`
        : (data?.labels ?? [])
            .map(
              (_, n) =>
                `<c:dPt><c:idx val="${n}"/><c:bubble3D val="0"/><c:spPr>${fill(n)}</c:spPr></c:dPt>`,
            )
            .join('');
  const all = series
    .map(({ name, values }, at) => {
      const now = data?.series[at];
      const called = name
        ? `<c:tx><c:strRef><c:f>${ref(name)}</c:f><c:strCache>${points([now?.name ?? ''])}</c:strCache></c:strRef></c:tx>`
        : '';
      const names = labels
        ? `<c:cat><c:strRef><c:f>${ref(labels)}</c:f><c:strCache>${points(data?.labels ?? [])}</c:strCache></c:strRef></c:cat>`
        : '';
      return `<c:ser><c:idx val="${at}"/><c:order val="${at}"/>${called}${look(at)}${names}<c:val><c:numRef><c:f>${ref(values)}</c:f><c:numCache><c:formatCode>General</c:formatCode>${points(now?.values ?? [])}</c:numCache></c:numRef></c:val>${type === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
    })
    .join('');
  const axes = `<c:axId val="111"/><c:axId val="222"/>`;
  const plot =
    type === 'pie'
      ? `<c:pieChart><c:varyColors val="1"/>${all}<c:firstSliceAng val="0"/></c:pieChart>`
      : type === 'line'
        ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${all}<c:marker val="1"/>${axes}</c:lineChart>`
        : `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${all}<c:gapWidth val="80"/>${axes}</c:barChart>`;
  const axis =
    type === 'pie'
      ? ''
      : `<c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:crossAx val="222"/><c:crosses val="autoZero"/></c:catAx><c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="111"/><c:crosses val="autoZero"/></c:valAx>`;
  const named = title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1300" b="1"/></a:pPr><a:r><a:rPr lang="en" sz="1300" b="1"/><a:t>${safe(title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`
    : '';
  const legend =
    type === 'pie' || series.length > 1
      ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>'
      : '';
  return `${head}<c:chartSpace xmlns:c="${drawn}/chart" xmlns:a="${drawn}/main" xmlns:r="${office}"><c:roundedCorners val="0"/><c:chart>${named}<c:autoTitleDeleted val="${title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}${axis}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}

/** Excel measures pictures in very small parts of an inch. */
const tiny = 9525;
const drawingXml = (charts: SheetChart[]) =>
  `${head}<xdr:wsDr xmlns:xdr="${drawn}/spreadsheetDrawing" xmlns:a="${drawn}/main">${charts
    .map(({ at, width, height, title }, n) => {
      const { row, column } = spotOf(at)!;
      const wide = Math.round((width / scale.width) * tiny);
      const high = Math.round(((height / scale.height) * 4 * tiny) / 3);
      return `<xdr:oneCellAnchor><xdr:from><xdr:col>${column - 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${wide}" cy="${high}"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${n + 2}" name="Chart ${n + 1}" descr="${safe(title)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${drawn}/chart"><c:chart xmlns:c="${drawn}/chart" xmlns:r="${office}" r:id="rId${n + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`;
    })
    .join('')}</xdr:wsDr>`;

const pointing = (all: [type: string, target: string][]) =>
  `${head}<Relationships xmlns="${packaged}/relationships">${all
    .map(
      ([type, target], at) =>
        `<Relationship Id="rId${at + 1}" Type="${office}/${type}" Target="${target}"/>`,
    )
    .join('')}</Relationships>`;

/** Writes a sheet for Excel, with its formulas, looks and charts. */
export function writeExcel(sheet: Sheet): Uint8Array {
  const looks = new Looks();
  const files: Record<string, string> = {};
  const types: string[] = [];
  const add = (path: string, type: string, xml: string) => {
    files[path] = xml;
    types.push(
      `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`,
    );
  };
  let drawings = 0;
  let charts = 0;
  calculating((calculator) => {
    for (const [at, tab] of sheet.tabs.entries()) {
      const names = Object.entries(tab.cells).flatMap(([name, { is }]) =>
        is === 'number' ? [name] : [],
      );
      const numbers = calculator.values(sheet, tab.id, names);
      const values = new Map(names.map((name, n) => [name, numbers[n]]));
      const number = at + 1;
      const { widths = {}, merges = [], frozen } = tab;
      const cols = Object.entries(widths)
        .map(([name, width]) => ({ column: spotOf(`${name}1`)!.column, width }))
        .sort((a, b) => a.column - b.column)
        .map(({ column, width }) => {
          const letters = Math.max(0, (width / scale.width - 5) / 7).toFixed(2);
          return `<col min="${column}" max="${column}" width="${letters}" customWidth="1"${width === 0 ? ' hidden="1"' : ''}/>`;
        })
        .join('');
      const pane = frozen
        ? `<pane${frozen.columns ? ` xSplit="${frozen.columns}"` : ''}${frozen.rows ? ` ySplit="${frozen.rows}"` : ''} topLeftCell="${cellName({ row: frozen.rows + 1, column: frozen.columns + 1 })}" activePane="${frozen.rows && frozen.columns ? 'bottomRight' : frozen.rows ? 'bottomLeft' : 'topRight'}" state="frozen"/>`
        : '';
      const usual = ((usualWidth / scale.width - 5) / 7).toFixed(2);
      const drawing = tab.charts?.length ? '<drawing r:id="rId1"/>' : '';
      add(
        `xl/worksheets/sheet${number}.xml`,
        'spreadsheetml.worksheet',
        `${head}<worksheet xmlns="${main}" xmlns:r="${office}"><sheetViews><sheetView workbookViewId="0"${at === 0 ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews><sheetFormatPr defaultColWidth="${usual}" defaultRowHeight="${usualHeight / scale.height}"/>${cols && `<cols>${cols}</cols>`}<sheetData>${cellsOf(tab, values, calculator.filling(sheet, tab.id), looks)}</sheetData>${merges.length > 0 ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : ''}${drawing}</worksheet>`,
      );
      if (!tab.charts?.length) continue;
      drawings++;
      files[`xl/worksheets/_rels/sheet${number}.xml.rels`] = pointing([
        ['drawing', `../drawings/drawing${drawings}.xml`],
      ]);
      add(`xl/drawings/drawing${drawings}.xml`, 'drawing', drawingXml(tab.charts));
      files[`xl/drawings/_rels/drawing${drawings}.xml.rels`] = pointing(
        tab.charts.map((_, n) => ['chart', `../charts/chart${charts + n + 1}.xml`]),
      );
      for (const chart of tab.charts) {
        add(`xl/charts/chart${++charts}.xml`, 'drawingml.chart', chartXml(chart, sheet));
      }
    }
  });
  const names = (sheet.names ?? [])
    .map(({ name, formula, tabId }) => {
      const scope = tabId
        ? ` localSheetId="${sheet.tabs.findIndex(({ id }) => id === tabId)}"`
        : '';
      return `<definedName name="${safe(name)}"${scope}>${safe(formula.replace(/^=/, ''))}</definedName>`;
    })
    .join('');
  add(
    'xl/workbook.xml',
    'spreadsheetml.sheet.main',
    `${head}<workbook xmlns="${main}" xmlns:r="${office}"><sheets>${sheet.tabs
      .map(
        ({ name }, at) => `<sheet name="${safe(name)}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`,
      )
      .join(
        '',
      )}</sheets>${names && `<definedNames>${names}</definedNames>`}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
  );
  add('xl/styles.xml', 'spreadsheetml.styles', looks.xml());
  files['xl/_rels/workbook.xml.rels'] = pointing([
    ...sheet.tabs.map((_, at): [string, string] => ['worksheet', `worksheets/sheet${at + 1}.xml`]),
    ['styles', 'styles.xml'],
  ]);
  files['_rels/.rels'] = pointing([['officeDocument', 'xl/workbook.xml']]);
  files['[Content_Types].xml'] =
    `${head}<Types xmlns="${packaged}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${types.join('')}</Types>`;
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([path, xml]) => [path, strToU8(xml)])),
  );
}
