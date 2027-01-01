import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Deck, type DocNode, moved, rangeName, rangeOf, type Sheet } from '@netrobot/api';
import { dataFolder, NetroBot, originals, type PluginPackage } from '@netrobot/core';
import { afterEach, beforeEach, expect, test } from 'vitest';

let base: string;
let netrobot: NetroBot;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const found = await originals();
  netrobot = await NetroBot.start({
    folder: dataFolder(join(base, 'data')),
    packages: found.filter((item): item is PluginPackage => 'manifest' in item),
  });
  await netrobot.firstAgent(person());
});
afterEach(async () => {
  await netrobot.stop();
  await rm(base, { recursive: true, maxRetries: 5 });
});
const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const cells = (all: Record<string, string>) =>
  Object.fromEntries(Object.entries(all).map(([name, typed]) => [name, { in: typed }]));

/** A sheet with two prices and their sum. */
async function prices() {
  const id = await netrobot.artefacts.create(person(), { kind: 'sheet', name: 'Prices' });
  const now = await netrobot.artefacts.get(person(), id);
  const [tab] = (now.content as Sheet).tabs;
  const content = (all: Record<string, string>): Sheet => ({
    tabs: [{ ...tab!, cells: cells(all) }],
  });
  const typed = { A1: 'Item', B1: 'Price', A2: 'Bolt', B2: '$5', A3: 'Nut', B3: '7', B4: '=B2+B3' };
  await netrobot.artefacts.save(person(), id, { revision: 1, content: content(typed) });
  return { id, typed, content, tabId: tab!.id };
}
const sheetOf = async (id: string) => (await netrobot.artefacts.get(person(), id)).content as Sheet;
const shows = async (id: string, cell: string) => {
  const { in: typed, out = typed } = (await sheetOf(id)).tabs[0]!.cells[cell] ?? {};
  return out;
};

test('the server calculates, whatever it is sent', async () => {
  const { id, content } = await prices();
  expect(await shows(id, 'B4')).toBe('$12');
  const sent = content({ A1: '=1/0', A2: '=A2', A3: '=10%*50', A4: '=NOPE(1)' });
  sent.tabs[0]!.cells['A3']!.out = '999';
  const { revision } = await netrobot.artefacts.get(person(), id);
  await netrobot.artefacts.save(person(), id, { revision, content: sent });
  const { tabs } = await sheetOf(id);
  expect(tabs[0]!.cells).toMatchObject({
    A1: { out: '#DIV/0!', is: 'error' },
    A2: { out: '#CIRC!', is: 'error' },
    A3: { out: '5', is: 'number' },
    A4: { out: '#NAME?', is: 'error' },
  });
});

test('a document follows the cells of a sheet, and its versions keep what they had', async () => {
  const { artefacts } = netrobot;
  const { id, typed, content, tabId } = await prices();
  const doc = await artefacts.create(person(), { name: 'Offer' });
  const given: DocNode = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'It costs:' }] },
      { type: 'numbers', attrs: { sheet: id, part: 'A4:B4', name: '' } },
    ],
  };
  const saved = await artefacts.save(person(), doc, { revision: 1, content: given });
  expect(saved.refreshed).toBe(true);
  expect(saved.preview).toContain('$12');
  const part = (await sheetOf(id)).tabs[0]!.parts![0]!;
  expect(part.cells).toBe('A4:B4');

  // The one who has the sheet open did not see that a place was made in it, and may go on.
  const next = { ...content({ ...typed, B3: '10' }) };
  const row = await artefacts.save(person(), id, { revision: 2, content: next });
  expect(row.refreshed).toBe(true);
  expect((await artefacts.get(person(), doc)).preview).toContain('$15');
  // So may the one who writes the document.
  const again = { ...given, content: [...given.content!, { type: 'paragraph' }] };
  await artefacts.save(person(), doc, { revision: saved.revision, content: again });
  expect((await artefacts.get(person(), doc)).preview).toContain('$15');
  const versions = await artefacts.versions(person(), doc);
  expect(versions.map(({ by }) => by)).toEqual(['You', 'The sheet "Prices"', 'You']);
  expect(JSON.stringify(await artefacts.version(person(), doc, 1))).toContain('$12');

  // A row above moves the place.
  const [tab] = (await sheetOf(id)).tabs;
  const before = tab!.cells;
  await artefacts.save(person(), id, {
    revision: (await artefacts.get(person(), id)).revision,
    content: {
      tabs: [
        {
          ...{ id: tabId, name: 'Sheet1' },
          cells: { B5: before['B4'], ...cells({ B2: '1', B3: '2' }) },
          parts: [{ id: part.id, cells: 'A5:B5' }],
        },
      ],
    },
  });
  expect((await artefacts.get(person(), doc)).preview).toMatch(/3$/);

  // What is deleted leaves its last numbers.
  await artefacts.delete(person(), id);
  const { content: now, revision } = await artefacts.get(person(), doc);
  await artefacts.save(person(), doc, { revision, content: now });
  expect((await artefacts.get(person(), doc)).preview).toMatch(/3$/);
});

test('a chart on a slide follows a sheet', async () => {
  const { artefacts } = netrobot;
  const { id } = await prices();
  const deck = await artefacts.create(person(), { kind: 'slides' });
  const slide = { id: 'a', layout: 'chart', title: 'Prices', text: '', notes: '' };
  const numbers = { sheet: 'Prices', cells: 'a1:b3' };
  await artefacts.save(person(), deck, {
    revision: 1,
    content: { theme: 'plain', slides: [{ ...slide, numbers }] },
  });
  const { slides } = (await artefacts.get(person(), deck)).content as Deck;
  expect(slides[0]!.numbers).toMatchObject({ sheet: id, name: 'Prices, A1:B3' });
  expect(slides[0]!.chart).toEqual({
    type: 'bar',
    labels: ['Bolt', 'Nut'],
    series: [{ name: 'Price', values: [5, 7] }],
  });
});

test('an agent makes a sheet and changes it with formulas', async () => {
  const [main] = await (await netrobot.plugins.use('agents')).list(person());
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: main!.id, jobId: 'job' });
  const tools = netrobot.artefacts.beside(
    netrobot.documents.beside(await netrobot.plugins.use('gateways')),
  );
  let calls = 0;
  const use = async (tool: string, input: object) =>
    (await tools.call(scope, { id: `job/${++calls}`, tool, input: input as never })) as {
      id: string;
      text: string;
    };
  const { id } = await use('create_artefact', {
    name: 'Costs',
    tabs: [
      {
        name: 'Work',
        rows: [
          ['Task', 'Hours'],
          ['Build', 8],
          ['Test', 4],
          ['', '=SUM(B2:B3)'],
        ],
        looks: [{ cells: 'A1:B1', look: { bold: true } }],
      },
    ],
  });
  expect((await use('read_artefact', { artefact: id })).text).toContain(
    'B4: "=SUM(B2:B3)" (shows "12")',
  );
  await use('change_artefact', {
    artefact: 'Costs',
    changes: [
      { do: 'insert', what: 'rows', at: 3, count: 1 },
      { do: 'enter', cells: { A3: 'Plan', B3: 2 } },
    ],
  });
  expect(await shows(id, 'B5')).toBe('14');
  await expect(
    use('change_artefact', { artefact: id, changes: [{ do: 'enter', tab: 'Nope', cells: {} }] }),
  ).rejects.toMatchObject({ code: 'invalid' });
  await use('create_artefact', { name: 'Plan', text: 'Hours:\n\n![](numbers:Costs/Work!A1:B2)' });
  expect((await use('read_artefact', { artefact: 'Plan' })).text).toMatch(
    /!\[Costs, A1:B2 shows now: Task \\?\| Hours \/ Build \\?\| 8\]\(numbers:[\w-]+\/[\w-]+\)/,
  );
});

test('cells keep their place when rows come and go', () => {
  const after = (cells: string, act: 'insert' | 'delete', at: number, count = 1) => {
    const change = { do: act, tabId: '', what: 'rows', at, count } as const;
    const next = moved(rangeOf(cells)!, change);
    return next && rangeName(next);
  };
  expect(after('B2:C4', 'insert', 2)).toBe('B3:C5');
  expect(after('B2:C4', 'insert', 4, 2)).toBe('B2:C6');
  expect(after('B2:C4', 'insert', 5)).toBe('B2:C4');
  expect(after('B2:C4', 'delete', 1)).toBe('B1:C3');
  expect(after('B2:C4', 'delete', 3, 5)).toBe('B2:C2');
  expect(after('B2:C4', 'delete', 1, 2)).toBe('B1:C2');
  expect(after('B2:C4', 'delete', 2, 3)).toBeUndefined();
});

test('a sheet goes out to Excel and as text, and comes in again', async () => {
  const { id } = await prices();
  const excel = await netrobot.artefacts.export(person(), id);
  expect(excel.name).toBe('Prices.xlsx');
  const back = await netrobot.artefacts.import(person(), 'Prices.xlsx', excel.bytes);
  expect(back).toMatchObject({ kind: 'sheet', name: 'Prices' });
  expect(await shows(back.id, 'B4')).toBe(await shows(id, 'B4'));
  const text = await netrobot.artefacts.export(person(), id, { as: 'csv' });
  expect(text.name).toBe('Prices.csv');
  expect(new TextDecoder().decode(text.bytes)).toContain('Bolt,$5');
  const table = await netrobot.artefacts.import(person(), 'list.csv', text.bytes);
  expect(await shows(table.id, 'A3')).toBe('Nut');
  await expect(
    netrobot.artefacts.import(person(), 'old.xls', new Uint8Array([1])),
  ).rejects.toMatchObject({ message: expect.stringContaining('.xlsx') as string });
});
