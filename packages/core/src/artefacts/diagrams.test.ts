import { type Diagram, diagramFrom, diagramStarts, diagramWords, type Flow } from '@netrobot/api';
import { expect, test } from 'vitest';

const flow = (text: string) => diagramFrom(`flowchart TD\n${text}`) as Flow;
const ends = (text: string) =>
  flow(text).lines.map(({ from, to, text, look, arrows }) => [
    `${from}>${to}`,
    text,
    look,
    arrows[1],
  ]);

test('what people begin with can be drawn', () => {
  for (const text of Object.values(diagramStarts)) expect(diagramFrom(text)).toHaveProperty('kind');
});

test('boxes, lines and groups are read as Mermaid writes them', () => {
  const { nodes } = flow(
    'a["Say [this]"] --> b(Round)\nb --> c([Pill]) & d[(Store)]\ne{{Step}}:::big; \nf((O)) --> g{Ask<br/>me}\n%% a note\nstyle a fill:#f00',
  );
  expect(nodes.map(({ shape, text }) => [shape, text])).toEqual([
    ['box', 'Say [this]'],
    ['round', 'Round'],
    ['pill', 'Pill'],
    ['store', 'Store'],
    ['step', 'Step'],
    ['circle', 'O'],
    ['question', 'Ask\nme'],
  ]);
  expect(ends('A-->B-->C\nA -->|yes| B\nA-- no -->C\nA -. maybe .-> B\nA-.->B\nA==>B')).toEqual([
    ['A>B', '', 'plain', true],
    ['B>C', '', 'plain', true],
    ['A>B', 'yes', 'plain', true],
    ['A>C', 'no', 'plain', true],
    ['A>B', 'maybe', 'dotted', true],
    ['A>B', '', 'dotted', true],
    ['A>B', '', 'thick', true],
  ]);
  expect(ends('A---B\nA --- C\nA & B --> C\nA---->B\nA == so ==> B\na-b --> c.d')).toEqual([
    ['A>B', '', 'plain', false],
    ['A>C', '', 'plain', false],
    ['A>C', '', 'plain', true],
    ['B>C', '', 'plain', true],
    ['A>B', '', 'plain', true],
    ['A>B', 'so', 'thick', true],
    ['a-b>c.d', '', 'plain', true],
  ]);
  const grouped = flow(
    'subgraph x [In the cloud]\na --> b\nsubgraph Inner part\nc\nend\nend\nx --> d',
  );
  expect(grouped.groups).toEqual([
    { id: 'x', text: 'In the cloud' },
    { id: 'Inner part', text: 'Inner part', group: 'x' },
  ]);
  expect(grouped.nodes.map(({ id, group }) => [id, group])).toEqual([
    ['a', 'x'],
    ['b', 'x'],
    ['c', 'Inner part'],
    ['d', undefined],
  ]);
});

test('a timeline keeps its parts, and what happens at a time', () => {
  const made = diagramFrom(
    'timeline\ntitle Plan\nsection 2027\nMarch : Start : Meet at 10:30\n: More\nApril',
  ) as Extract<Diagram, { kind: 'timeline' }>;
  expect(made).toMatchObject({
    title: 'Plan',
    times: [
      { part: '2027', when: 'March', events: ['Start', 'Meet at 10:30', 'More'] },
      { when: 'April', events: [] },
    ],
  });
  expect(diagramWords('timeline\nMarch : Start')).toBe('March\nStart');
});

test('a mistake says in which line it is', () => {
  expect(diagramFrom('flowchart TD\n\na[One --> b')).toMatchObject({ line: 3 });
  expect(diagramFrom('flowchart TD\na -->')).toMatchObject({ line: 2 });
  expect(diagramFrom('flowchart TD\na ~ b')).toMatchObject({ line: 2 });
  expect(diagramFrom('flowchart TD\nsubgraph x\na')).toMatchObject({ line: 3 });
  expect(diagramFrom('sequenceDiagram\na->>b: hi')).toMatchObject({ line: 1 });
  expect(diagramFrom('')).toMatchObject({ line: 1 });
  // A very long line takes no time.
  expect(diagramFrom(`flowchart TD\na${'-'.repeat(19_000)}`)).toHaveProperty('message');
});
