import {
  type ArtefactContent,
  brightness,
  fieldPattern,
  type Sheet,
  type Template,
  type UsedBrand,
} from '@netrobot/api';
import { cleanDeck } from './deck.js';
import { fromMarkdown } from './markdown.js';
import { calculated, cleanSheet } from './sheet.js';

/** The same with each text in it changed. Ids and the like have none of what is looked for. */
function withTexts<T>(value: T, change: (text: string) => string): T {
  if (typeof value === 'string') return change(value) as T;
  if (Array.isArray(value)) return value.map((one: unknown) => withTexts(one, change)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => [name, withTexts(one as unknown, change)]),
  ) as T;
}

/** In a diagram, A{{Words}} is a box with a shape, and not a place to fill. */
const inDiagram = new RegExp(`(?<![\\p{L}\\p{N}_])${fieldPattern.source}`, 'gu');
const placesIn = (text: string) =>
  /^\s*(flowchart|graph)\b/.test(text) ? inDiagram : fieldPattern;

/** What is asked for, in the order in which it is there, and each only once. */
export function fieldsIn(...all: unknown[]): string[] {
  const found = new Map<string, string>();
  withTexts(all, (text) => {
    for (const [, name = ''] of text.matchAll(placesIn(text))) {
      const wanted = name.trim();
      if (wanted && !found.has(wanted.toLowerCase())) found.set(wanted.toLowerCase(), wanted);
    }
    return text;
  });
  return [...found.values()];
}

/** With what was given in those places. Any other stays, so that it can be seen and filled later. */
export function filled<T>(content: T, given: Record<string, string>): T {
  const values = new Map(
    Object.entries(given).map(([name, value]) => [
      name.trim().toLowerCase(),
      value.replace(/\s+/g, ' ').trim().slice(0, 500),
    ]),
  );
  return withTexts(content, (text) =>
    text.replace(
      placesIn(text),
      (all, name: string) => values.get(name.trim().toLowerCase()) || all,
    ),
  );
}

export interface StartingTemplate extends Omit<Template, 'fields' | 'isOwn'> {
  /** What a new one is called, if nobody says so. */
  title: string;
  content(brand: UsedBrand | undefined): ArtefactContent;
}

const proposal = `# Proposal for {{Client}}

**{{Project}}**

Prepared by {{Your name}}, {{Date}}

## In short

Say in three or four sentences what {{Client}} needs, what you propose, what it costs and when it is done. Many people read only this.

## What you need

- The problem today, and what it costs
- What should be different when this is done
- What must stay as it is

## What we propose

Describe the solution in plain words. Say first what {{Client}} gets, and then how it works.

### What is included

- The first part
- The second part
- The third part

### What is not included

- What someone could expect, but is not part of this price

## When

| Step | What happens | Done by |
| --- | --- | --- |
| 1 | We agree on the details | |
| 2 | We build and show the first part | |
| 3 | You test, and we finish | |

## Price

| Part | Price |
| --- | --- |
| First part | |
| Second part | |
| **Total** | |

Prices are without tax. This proposal can be accepted for 30 days.

## Why us

Two or three short examples of similar work, with what it brought.

## Next step

To go ahead, sign below or answer by email. We can start within two weeks.

| For {{Client}} | For us |
| --- | --- |
| Name: | Name: {{Your name}} |
| Date: | Date: |
| Signature: | Signature: |`;

const solution = `# {{Project}}: solution document

For {{Client}}. Written by {{Your name}}, {{Date}}

## Summary

What is being built, for whom, and the most important decisions. Half a page at most.

## Background

What there is today, and why it has to change.

## What it must do

| Number | What is needed | How important |
| --- | --- | --- |
| 1 | | Must |
| 2 | | Should |
| 3 | | Could |

## The solution

### Overview

The main parts and how they work together. A picture helps here.

### The parts

| Part | What it does | Made with |
| --- | --- | --- |
| | | |
| | | |

### Data

What is kept, where, for how long, and who can see it.

### Connections

Which other systems it talks to, and what goes back and forth.

## Security

- How people sign in
- What is protected, and how
- What is recorded

## Running it

Where it runs, who looks after it, how it is backed up, and what happens when something breaks.

## Decisions

| Decision | Why | What else was considered |
| --- | --- | --- |
| | | |

## Risks

| Risk | What we do about it |
| --- | --- |
| | |

## Plan

| Step | Result | Done by |
| --- | --- | --- |
| 1 | | |
| 2 | | |

## Open questions

- What still has to be answered, and by whom`;

const pitch = {
  theme: 'plain',
  slides: [
    { layout: 'title', title: '{{Company}}', text: 'What you do, in one sentence\n{{Date}}' },
    {
      layout: 'text',
      title: 'The problem',
      text: '- Who has this problem\n- What it costs them today\n- Why what there is does not solve it',
      notes: 'Tell about one real customer.',
    },
    {
      layout: 'text',
      title: 'The solution',
      text: '- What {{Company}} does about it\n- What is better for the customer\n- Why now',
    },
    {
      layout: 'two',
      title: 'How it works',
      text: '**For the customer**\n- First step\n- Second step\n- Third step',
      more: '**Behind it**\n- What makes it work\n- What nobody else has',
    },
    {
      layout: 'text',
      title: 'The market',
      text: '- How many customers there are\n- What they spend\n- Which of them come first',
      notes: 'Say where each number comes from.',
    },
    {
      layout: 'table',
      title: 'Others in the market',
      text: '',
      table: [
        ['', '{{Company}}', 'Other 1', 'Other 2'],
        ['What matters most', '', '', ''],
        ['What matters next', '', '', ''],
        ['Price', '', '', ''],
      ],
    },
    {
      layout: 'text',
      title: 'How we earn money',
      text: '- What customers pay, and for what\n- What it costs to serve them\n- How we find new ones',
    },
    {
      layout: 'text',
      title: 'Where we are',
      text: '- Customers and sales so far\n- What we learned\n- What comes next',
      notes: 'A chart of real sales is better than words. Change the layout to Chart for it.',
    },
    { layout: 'text', title: 'The team', text: '- Name, and what they did before\n- Name\n- Name' },
    {
      layout: 'two',
      title: 'What we ask',
      text: '**We raise**\n- How much\n- On which terms',
      more: '**We use it for**\n- First\n- Second\n- Third',
    },
    { layout: 'title', title: 'Thank you', text: '{{Your name}}\n{{Email}}' },
  ],
};

/** Every number on it is calculated from the days, rates and shares that someone types in. */
function calculation(brand: UsedBrand | undefined): Sheet {
  const accent = brand?.accent ?? '#1f4e79';
  const head = {
    bold: true,
    fill: accent,
    color: brightness(accent) > 0.4 ? '#191919' : '#ffffff',
  };
  const money = '#,##0.00';
  const first = 5;
  const last = 10;
  const cells: Record<string, { in: string; look?: object }> = {
    A1: { in: '{{Project}}', look: { bold: true, size: 18, color: accent } },
    A2: { in: 'For {{Client}}. Type in the white cells. Everything else is calculated.' },
  };
  const put = (row: number, all: string[], look?: object, from = 0) =>
    all.forEach((text, at) => {
      if (text === '' && !look) return;
      cells[`${'ABCDEF'[at + from]}${row}`] = { in: text, ...(look && { look }) };
    });
  put(4, ['Work', 'Days', 'Cost per day', 'Price per day', 'Cost', 'Price'], head);
  for (const at of ['B', 'C', 'D', 'E', 'F']) {
    cells[`${at}4`]!.look = { ...head, align: 'right' };
  }
  const work = ['Design', 'Build', 'Test', 'Project lead', 'Training', 'Travel'];
  const days = ['10', '30', '8', '6', '2', '0'];
  work.forEach((name, at) => {
    const row = first + at;
    put(row, [name, days[at]!]);
    put(row, ['400', '650', `=B${row}*C${row}`, `=B${row}*D${row}`], { format: money }, 2);
  });
  const sum = (column: string) => `=SUM(${column}${first}:${column}${last})`;
  put(11, ['Total', sum('B'), '', '', sum('E'), sum('F')], {
    ...{ bold: true, lines: 'T', format: money },
  });
  cells['B11']!.look = { bold: true, lines: 'T' };
  cells['A11']!.look = { bold: true, lines: 'T' };
  put(13, ['Safety and profit', ''], head);
  const share = { format: '0%' };
  const shown = { format: money };
  const rows: [string, string, object][] = [
    ['For what goes wrong', '10%', share],
    ['Discount', '0%', share],
    ['Tax', '10%', share],
    ['Price without tax', '=F11*(1+B14)*(1-B15)', shown],
    ['Tax on it', '=B17*B16', shown],
    ['Price with tax', '=B17+B18', { ...shown, bold: true }],
    ['Profit', '=B17-E11', shown],
    ['Share of profit', '=IF(B17=0,0,B20/B17)', { format: '0.0%' }],
  ];
  rows.forEach(([name, value, look], at) => {
    cells[`A${14 + at}`] = { in: name, ...('bold' in look && { look: { bold: true } }) };
    cells[`B${14 + at}`] = { in: value, look };
  });
  put(23, ['Is it worth it for the client?', ''], head);
  const worth: [string, string, object][] = [
    ['What it saves each month', '5000', shown],
    ['What it costs each month', '500', shown],
    [
      'Months until it has paid for itself',
      '=IF(B24>B25,B17/(B24-B25),"Never")',
      { format: '0.0' },
    ],
  ];
  worth.forEach(([name, value, look], at) => {
    cells[`A${24 + at}`] = { in: name };
    cells[`B${24 + at}`] = { in: value, look };
  });
  return calculated(
    cleanSheet({
      tabs: [
        {
          ...{ id: 'costs', name: 'Costs', cells },
          widths: { A: 250, B: 110, C: 110, D: 110, E: 120, F: 120 },
          charts: [
            {
              ...{ id: 'chart', type: 'bar', title: 'Cost and price', at: 'H4' },
              ...{ width: 520, height: 320 },
              labels: { tabId: 'costs', cells: `A${first}:A${last}` },
              series: ['E', 'F'].map((column) => ({
                name: { tabId: 'costs', cells: `${column}4` },
                values: { tabId: 'costs', cells: `${column}${first}:${column}${last}` },
              })),
            },
          ],
        },
      ],
    }),
  );
}

export const startingTemplates: StartingTemplate[] = [
  {
    ...{ id: 'proposal', kind: 'document', name: 'Proposal' },
    about: 'What you offer a client, with the price, the time it takes and a place to sign.',
    title: 'Proposal for {{Client}}',
    content: () => fromMarkdown(proposal),
  },
  {
    ...{ id: 'solution', kind: 'document', name: 'Solution document' },
    about: 'How something is built: what it must do, its parts, security, decisions and risks.',
    title: '{{Project}}, solution document',
    content: () => fromMarkdown(solution),
  },
  {
    ...{ id: 'pitch', kind: 'slides', name: 'Pitch deck' },
    about: 'Eleven slides for investors or a first meeting.',
    title: '{{Company}}, pitch',
    content: () => cleanDeck(pitch),
  },
  {
    ...{ id: 'calculation', kind: 'sheet', name: 'Project calculation' },
    about: 'Days and rates to cost, price, tax and profit, and when it has paid for itself.',
    title: '{{Project}}, calculation',
    content: calculation,
  },
];
