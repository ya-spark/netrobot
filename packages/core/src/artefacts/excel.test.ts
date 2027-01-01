import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import { readCsv, readExcel } from './read-excel.js';
import { calculated, cleanSheet } from './sheet.js';
import { writeExcel } from './write-excel.js';

const main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const near = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const point = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://x/relationships/${type}" Target="${target}"/>`;

/** A file as Excel writes it, with these cells. */
const file = (cells: string, rest = '', more: Record<string, string> = {}) =>
  zipSync(
    Object.fromEntries(
      Object.entries({
        'xl/workbook.xml': `<workbook ${main} ${near}><sheets><sheet name="Data" sheetId="1" r:id="a"/></sheets><definedNames><definedName name="Rate">Data!$B$2</definedName></definedNames></workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships>${point('a', 'worksheet', 'worksheets/sheet1.xml')}${point('b', 'styles', 'styles.xml')}${point('c', 'sharedStrings', 'sharedStrings.xml')}</Relationships>`,
        'xl/sharedStrings.xml': `<sst ${main}><si><t>Item</t></si><si><r><t>Two </t></r><r><rPr><b/></rPr><t>parts</t></r></si><si><t>0012</t></si></sst>`,
        'xl/styles.xml': `<styleSheet ${main}><numFmts><numFmt numFmtId="170" formatCode="[$-409]dd/mm/yyyy;@"/></numFmts><fonts><font><sz val="10"/></font><font><b/><sz val="20"/><color rgb="FFFF0000"/></font></fonts><fills><fill><patternFill patternType="none"/></fill></fills><borders><border/><border><top style="thin"/><bottom style="double"/></border></borders><cellXfs><xf/><xf numFmtId="170"/><xf fontId="1" borderId="1"><alignment horizontal="center" wrapText="1"/></xf></cellXfs></styleSheet>`,
        'xl/worksheets/sheet1.xml': `<worksheet ${main} ${near}>${rest}<sheetData>${cells}</sheetData></worksheet>`,
        ...more,
      }).map(([name, xml]) => [name, strToU8(xml)]),
    ),
  );
const cellsIn = (bytes: Uint8Array) => readExcel(bytes).content.tabs[0]!.cells;

test('words, looks, days and formulas come in from Excel', () => {
  const { A1, B1, C1, A2, B2 } = cellsIn(
    file(
      '<row r="1"><c r="A1" t="s" s="2"><v>1</v></c><c r="B1" s="1"><v>46419</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2"><f>Rate*2</f><v>10</v></c><c r="B2"><v>5</v></c></row>',
    ),
  );
  expect(A1).toEqual({
    in: 'Two parts',
    look: {
      ...{ bold: true, size: 22, color: '#ff0000', align: 'center', wrap: true, lines: 'tB' },
    },
  });
  expect(B1).toMatchObject({ in: '46419', out: '01/02/2027' });
  expect(C1).toMatchObject({ in: "'0012", out: '0012' });
  expect(A2).toMatchObject({ in: '=Rate*2', out: '10' });
  expect(B2).toMatchObject({ in: '5' });
});

test('formulas that are shared, and those with names of tables, become plain ones', () => {
  const cells = cellsIn(
    file(
      '<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2"><f t="shared" ref="B2:B3" si="0">A2*10</f><v>10</v></c></row><row r="3"><c r="A3"><v>2</v></c><c r="B3"><f t="shared" si="0"/><v>20</v></c></row><row r="5"><c r="A5"><f>SUM(Prices[Item])</f><v>3</v></c></row>',
      '',
      {
        'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships>${point('t', 'table', '../tables/table1.xml')}</Relationships>`,
        'xl/tables/table1.xml': `<table ${main} displayName="Prices" ref="A1:A3"><tableColumns><tableColumn name="Item"/></tableColumns></table>`,
      },
    ),
  );
  expect(cells['B3']).toMatchObject({ in: '=A3*10', out: '20' });
  expect(cells['A5']).toMatchObject({ in: '=SUM($A$2:$A$3)', out: '3' });
});

test('what cannot be calculated here keeps the result of Excel, and is named', () => {
  const { content, leftOut } = readExcel(
    file(
      '<row r="1"><c r="A1"><f>CUBEVALUE("x")</f><v>7</v></c><c r="B1"><f>A1*2</f><v>14</v></c><c r="C1"><f>1+1</f><v>3</v></c></row>',
    ),
  );
  expect(content.tabs[0]!.cells).toMatchObject({
    A1: { in: '7' },
    B1: { in: '=A1*2', out: '14' },
    C1: { in: '=1+1', out: '2' },
  });
  expect(leftOut).toEqual([
    'Formulas that are not known here. Their last result stays: A1',
    'The same result as in Excel for some formulas. Please check C1',
  ]);
});

test('a formula of before Excel could fill cells uses the cell in its own row', () => {
  const row = (at: number, more = '') =>
    `<row r="${at}"><c r="A${at}"><v>${at}</v></c>${more}</row>`;
  const cells = cellsIn(file(row(1) + row(2, '<c r="B2"><f>A1:A3*2</f><v>4</v></c>') + row(3)));
  expect(cells['B2']).toMatchObject({ in: '=A2*2', out: '4' });
  expect(cells['B3']).toBeUndefined();
});

test('a sheet goes to Excel and comes back the same', () => {
  const ref = (cells: string) => ({ tabId: 'a', cells });
  const look = {
    ...{ bold: true, underline: true, size: 14, color: '#112233', fill: '#ffee00' },
    ...{ align: 'right', wrap: true, lines: 'Tb', format: '"€"#,##0.00' },
  };
  const sheet = cleanSheet({
    tabs: [
      {
        ...{ id: 'a', name: "It's <1>", widths: { A: 180, B: 0 }, heights: { 2: 56 } },
        ...{ merges: ['C1:D1'], frozen: { rows: 1, columns: 0 } },
        cells: {
          ...{ A1: { in: 'a & <b>' }, A2: { in: '5', look }, A3: { in: '=A2/3' } },
          ...{
            A4: { in: '=1/0' },
            A5: { in: '=TRUE' },
            A6: { in: "'007" },
            C3: { in: '2027-02-01' },
          },
          ...{ E1: { in: '=SORT(A2:A3)' }, F1: { in: '=XLOOKUP(5,A2:A3,A2:A3)' } },
        },
        charts: [
          {
            ...{ id: 'c', type: 'line', title: 'T & T', at: 'F2', width: 480, height: 280 },
            ...{ labels: ref('A2:A3'), series: [{ values: ref('A2:A3') }] },
          },
        ],
      },
      { id: 'b', name: 'Two', cells: { A1: { in: "='It''s <1>'!A2" } } },
    ],
    names: [{ name: 'Rate', formula: "'It''s <1>'!$A$2" }],
  });
  const bytes = writeExcel(sheet);
  const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']!);
  expect(xml).toContain('<f>A2/3</f><v>1.66666666666667</v>');
  expect(xml).toContain('<f t="array" ref="E1:E2">_xlfn._xlws.SORT(A2:A3)</f>');
  expect(xml).toContain('_xlfn.XLOOKUP(');
  const { content, leftOut } = readExcel(bytes);
  expect(leftOut).toEqual([]);
  const [was, now] = [sheet, content].map(({ tabs }) =>
    tabs.map(({ name, cells, merges, frozen }) => ({ name, cells, merges, frozen })),
  );
  expect(now).toEqual(was);
  const [tab] = content.tabs;
  expect(tab!.widths).toMatchObject({ A: 180, B: 0 });
  expect(tab!.heights).toEqual({ 2: 56 });
  expect(tab!.charts![0]).toMatchObject({
    ...{ type: 'line', title: 'T & T', at: 'F2' },
    data: sheet.tabs[0]!.charts![0]!.data,
  });
  expect(calculated(content).names).toHaveLength(1);
});

test('a table of text opens, and nothing in it is run', () => {
  const text = 'Name;Amount\n"Bolt; large";5\n007;=1+1\n';
  const { cells } = readCsv(new TextEncoder().encode(text)).content.tabs[0]!;
  expect(cells).toMatchObject({
    ...{ A2: { in: 'Bolt; large' }, B2: { is: 'number' } },
    ...{ A3: { out: '007' }, B3: { out: '=1+1' } },
  });
});

test('what is not an Excel file is refused in plain words', () => {
  expect(() => readExcel(new Uint8Array([1, 2, 3]))).toThrow(
    'could not be opened as an Excel file',
  );
});
