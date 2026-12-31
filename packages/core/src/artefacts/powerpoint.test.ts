import type { Deck, Slide } from '@netrobot/api';
import { boxesOf, linesOf, sizeFor } from '@netrobot/api';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import { extract } from '../documents/extract.js';
import { changedDeck, cleanDeck } from './deck.js';
import { artefactKinds } from './kinds.js';
import { readPowerPoint } from './read-powerpoint.js';
import { writePowerPoint } from './write-powerpoint.js';

const png = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const slide = (part: Partial<Slide>): Slide => ({
  id: (part.title ?? 'x').replace(/\W/g, ''),
  layout: 'text',
  title: '',
  text: '',
  notes: '',
  ...part,
});
const deck: Deck = {
  theme: 'warm',
  slides: [
    slide({ layout: 'title', title: 'Our year', text: 'For everyone' }),
    slide({
      title: 'Why & how',
      text: '- One **bold** word\n  - Deeper\n- Two\nA line',
      notes: 'Say hello <first>',
    }),
    slide({ layout: 'two', title: 'Sides', text: '- Left', more: '- Right' }),
    slide({
      layout: 'chart',
      title: 'Sales',
      text: '- Up',
      chart: {
        type: 'bar',
        labels: ['Q1', 'Q2'],
        series: [
          { name: 'North', values: [1, 2.5] },
          { name: 'South', values: [3, -4] },
        ],
      },
    }),
    slide({
      layout: 'table',
      title: 'Plan',
      table: [
        ['Who', 'What'],
        ['Sam', 'Cake'],
      ],
    }),
    slide({ layout: 'picture', title: 'Us', picture: { id: 'p1', alt: 'A dot' } }),
  ],
};
const written = () =>
  writePowerPoint('Our year', deck, new Map([['p1', { type: 'image/png', bytes: png }]]));

test('slides go to PowerPoint and come back', async () => {
  const { content, pictures, leftOut } = readPowerPoint(await written());
  expect(pictures).toHaveLength(1);
  // The line on the first slide is only for looks.
  expect(leftOut).toEqual([
    'The exact place and colour of each thing',
    'Drawn shapes, lines and arrows',
  ]);
  const shown = content.slides.map(({ id: _, picture, ...rest }) => ({
    ...rest,
    ...(picture && { picture: { ...picture, id: 'p1' } }),
  }));
  expect(shown).toEqual(deck.slides.map(({ id: _, ...rest }) => rest));
});

test('agents can find what is on slides in a library', async () => {
  const { text } = await extract('a.pptx', await written());
  expect(text).toContain('[Slide 1]\nOur year\nFor everyone');
  expect(text).toContain('Sam\nCake');
  await expect(extract('a.pptx', png)).rejects.toThrow('PowerPoint');
});

test('the look of a file is kept if it can be read', async () => {
  const files = unzipSync(await written());
  const [theme, master] = ['ppt/theme/theme1.xml', 'ppt/slideMasters/slideMaster1.xml'];
  files[theme] = strToU8(
    strFromU8(files[theme]!).replace(
      /<a:accent1>.*?<\/a:accent1>/s,
      '<a:accent1><a:srgbClr val="AA0000"/></a:accent1>',
    ),
  );
  expect(strFromU8(files[master]!)).toContain('clrMap');
  expect(readPowerPoint(zipSync(files)).content).toMatchObject({
    theme: 'own',
    own: { back: '#ffffff', text: '#000000', accent: '#aa0000' },
  });
  expect(() => readPowerPoint(zipSync({ 'word/document.xml': png }))).toThrow('not a PowerPoint');
});

test('only what slides know is kept', () => {
  const made = cleanDeck({
    theme: 'toString',
    own: { back: 'url(x)', text: '#000000', accent: '#000000' },
    slides: [
      { id: 'a', layout: 'spin', title: 5, onclick: 'x', picture: { id: '../a' } },
      { id: 'a', layout: 'chart', chart: { labels: ['x', 'y'], series: [{ values: ['3', {}] }] } },
      { layout: 'table', table: [['a'], ['b', 'c'], 'no'] },
    ],
  });
  expect(made.theme).toBe('plain');
  expect(made.own).toBeUndefined();
  const [first, second, third] = made.slides;
  expect(first).toEqual({ id: 'a', layout: 'text', title: '5', text: '', notes: '' });
  expect(second!.id).not.toBe('a');
  expect(second!.chart!.series).toEqual([{ name: '', values: [3, 0] }]);
  expect(third!.table).toEqual([
    ['a', ''],
    ['b', 'c'],
    ['', ''],
  ]);
  expect(cleanDeck(undefined).slides).toHaveLength(1);
});

test('changes use the numbers from before', () => {
  const titles = (changed: Deck | 'missing') =>
    changed === 'missing' ? changed : changed.slides.map(({ title }) => title);
  expect(
    titles(
      changedDeck(deck, [
        { do: 'remove', slide: 1 },
        { do: 'add_after', slide: 1, content: { title: 'New' } },
        { do: 'replace', slide: 6, content: { title: 'Last' } },
      ]),
    ),
  ).toEqual(['New', 'Why & how', 'Sides', 'Sales', 'Plan', 'Last']);
  expect(titles(changedDeck(deck, [{ do: 'remove', slide: 7 }]))).toBe('missing');
});

test('notes stay with a slide that is written again', () => {
  const next = changedDeck(deck, [{ do: 'replace', slide: 2, content: { title: 'New' } }]);
  if (next === 'missing') throw new Error();
  expect(next.slides[1]).toMatchObject({
    id: 'Whyhow',
    title: 'New',
    notes: 'Say hello <first>',
  });
  expect(artefactKinds.slides.differing(cleanDeck(deck), next)).toEqual([1]);
  expect(artefactKinds.slides.withOnly(next, ['p1'])).toEqual(next);
  expect(JSON.stringify(artefactKinds.slides.withOnly(next, ['p1']))).toBe(JSON.stringify(next));
  expect(artefactKinds.slides.pictures(artefactKinds.slides.withOnly(next, []))).toEqual([]);
});

test('text gets smaller until it fits', () => {
  expect(linesOf('  - a **b**')).toEqual([
    {
      bullet: true,
      level: 1,
      runs: [
        { text: 'a ', bold: false },
        { text: 'b', bold: true },
      ],
    },
  ]);
  expect(sizeFor('Short', 6, 5, 24)).toBe(24);
  const long = 'word '.repeat(400);
  expect(sizeFor(long, 6, 5, 24)).toBeLessThan(15);
  expect(boxesOf(deck.slides[3]!).map(({ part }) => part)).toEqual(['title', 'text', 'chart']);
});
