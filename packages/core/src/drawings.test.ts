import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deck, DocNode } from '@netrobot/api';
import {
  dataFolder,
  type DrawOrder,
  NetroBot,
  originals,
  type PluginPackage,
} from '@netrobot/core';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { seenContent } from './services/shares.js';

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
const agents = () => netrobot.plugins.use('agents');
const netro = async () => (await (await agents()).list(person()))[0]!.id;
const as = (agentId: string) =>
  netrobot.scopes.make({ workspaceId: 'home', agentId, jobId: 'job' });
const gateways = async () =>
  netrobot.artefacts.beside(netrobot.documents.beside(await netrobot.plugins.use('gateways')));
let calls = 0;
const use = async (agentId: string, tool: string, input: object, id = `job/${++calls}`) =>
  (await (await gateways()).call(as(agentId), { id, tool, input: input as never })) as {
    id: string;
    text: string;
    mistakes?: string[];
    link: string;
    artefacts: { name: string }[];
  };

/** The smallest picture there is. */
const dot = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

const text = `Our plan:

\`\`\`mermaid
flowchart TD
  a[Start] --> b[End]
%% only for us
\`\`\`

\`\`\`chart
{"type":"line",
"labels":["May","June"],
"series":[{"name":"Hours","values":[3,5]}]}
\`\`\``;

test('agents write diagrams and charts as text, and change a part of them', async () => {
  const agent = await netro();
  const made = await use(agent, 'create_artefact', { name: 'Plan', text });
  expect(made.mistakes).toBeUndefined();
  const read = async () => (await use(agent, 'read_artefact', { artefact: made.id })).text;
  expect(await read()).toBe(text);
  await use(agent, 'change_artefact', {
    artefact: made.id,
    old: '"values":[3,5]',
    new: '"values":[3,9]',
  });
  const wrong = await use(agent, 'change_artefact', {
    artefact: made.id,
    old: 'b[End]',
    new: 'b[End',
  });
  expect(wrong.mistakes).toEqual(['Diagram 1 is not drawn. Line 2: "]" is missing after "b[".']);
  const { content } = await netrobot.artefacts.get(person(), made.id);
  expect((content as DocNode).content!.map(({ type }) => type)).toEqual([
    'paragraph',
    'diagram',
    'chart',
  ]);
  expect(await read()).toContain('[3,9]');
  // What can not be read as a chart stays as it was written.
  const odd = await use(agent, 'create_artefact', { name: 'Odd', text: '```chart\n{"type":\n```' });
  expect((await use(agent, 'read_artefact', { artefact: odd.id })).text).toBe(
    '```chart\n{"type":\n```',
  );
});

test('a chart in a document follows a sheet, and others do not see which', async () => {
  const agent = await netro();
  const sheet = await use(agent, 'create_artefact', {
    name: 'Costs',
    tabs: [
      {
        name: 'Work',
        rows: [
          ['Task', 'Hours'],
          ['Build', '8'],
          ['Test', '3'],
        ],
      },
    ],
  });
  const numbers = { sheet: 'Costs', cells: 'Work!A1:B3' };
  const { id } = await use(agent, 'create_artefact', {
    name: 'Plan',
    text: `\`\`\`chart\n${JSON.stringify({ type: 'pie', numbers })}\n\`\`\``,
  });
  const content = async () => (await netrobot.artefacts.get(person(), id)).content;
  const attrs = async () => ((await content()) as DocNode).content![0]!.attrs;
  const series = (values: number[]) => ({
    labels: ['Build', 'Test'],
    series: [{ name: 'Hours', values }],
  });
  expect(await attrs()).toMatchObject({
    ...{ sheet: sheet.id, name: 'Costs, A1:B3' },
    chart: { type: 'pie', ...series([8, 3]) },
  });
  await use(agent, 'change_artefact', {
    artefact: sheet.id,
    changes: [{ do: 'enter', tab: 'Work', cells: { B2: '12' } }],
  });
  expect(await attrs()).toMatchObject({ chart: series([12, 3]) });
  const seen = JSON.stringify(seenContent('document', await content()));
  expect(seen).toContain('12');
  expect(seen).not.toContain(sheet.id);
  expect(seen).not.toContain('Costs');
});

test('Word and PowerPoint get them as pictures, or as words without a browser', async () => {
  const agent = await netro();
  const { id } = await use(agent, 'create_artefact', { name: 'Plan', text });
  const diagram = 'flowchart LR\n  a[Left] --> b[Right]';
  const slides = [
    { layout: 'diagram', title: 'How', diagram },
    { layout: 'diagram', title: 'Wrong', diagram: 'pie' },
  ];
  const deck = await use(agent, 'create_artefact', { name: 'Deck', slides });
  expect(deck.mistakes).toHaveLength(1);
  const files = async (id: string) =>
    unzipSync((await netrobot.artefacts.export(person(), id, {})).bytes);
  const words = strFromU8((await files(id))['word/document.xml']!);
  expect(words).toContain('a[Start] --&gt; b[End]');
  expect(words).toContain('June');

  const orders: DrawOrder[] = [];
  netrobot.printer = (order) => {
    orders.push(order as DrawOrder);
    const all = (order as DrawOrder).drawings.map((_, at) => [`slide-${at}.png`, dot]);
    return Promise.resolve(zipSync(Object.fromEntries(all) as Record<string, Uint8Array>));
  };
  const drawn = strFromU8((await files(id))['word/document.xml']!);
  expect(drawn.match(/<w:drawing>/g)).toHaveLength(2);
  expect(drawn).not.toContain('--&gt;');
  const shown = await files(deck.id);
  expect(strFromU8(shown['ppt/slides/slide1.xml']!)).toContain('<p:pic>');
  expect(strFromU8(shown['ppt/slides/slide2.xml']!)).toContain('pie');
  expect(orders.map(({ drawings }) => drawings.length)).toEqual([2, 1]);

  // Notes in the text are not for others.
  const { content } = await netrobot.artefacts.get(person(), id);
  expect(JSON.stringify(seenContent('document', content))).not.toContain('only for us');
  const seen = seenContent('slides', (await netrobot.artefacts.get(person(), deck.id)).content);
  expect((seen as Deck).slides[0]!.diagram).toBe(diagram);
});
