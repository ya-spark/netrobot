import { diagramFrom, type Flow } from '@netrobot/api';
import { expect, test } from 'vitest';
import { flowScene } from './diagram-layout.js';
import { printPage } from './print.js';

const scene = (text: string) => flowScene(diagramFrom(text) as Flow);

test('boxes lie in the order in which they were written, and a group is around its own', () => {
  const { nodes, groups, lines } = scene(
    'flowchart TD\nlead --> one\nlead --> two\nlead --> three\nsubgraph g [Group]\none --> deep\nend\ng --> last',
  );
  const at = Object.fromEntries(nodes.map((one) => [one.node.id, one]));
  expect(at['one']!.x).toBeLessThan(at['two']!.x);
  expect(at['two']!.x).toBeLessThan(at['three']!.x);
  expect(at['lead']!.y).toBeLessThan(at['one']!.y);
  const [group] = groups;
  for (const id of ['one', 'deep']) {
    expect(at[id]!.y).toBeGreaterThan(group!.y);
    expect(at[id]!.y + at[id]!.h).toBeLessThan(group!.y + group!.h);
  }
  expect(at['last']!.y).toBeGreaterThan(group!.y + group!.h);
  // The line from the group begins at its edge.
  const from = Number(/^M[\d.-]+ ([\d.-]+)/.exec(lines.at(-1)!.path)![1]);
  expect(from).toBeCloseTo(group!.y + group!.h, 0);
});

test('odd ones are drawn too', () => {
  expect(scene('flowchart LR\na --> a\na --> b --> a\nc').nodes).toHaveLength(3);
  expect(
    scene('flowchart TD\nsubgraph x\nend\nx --> y\nsubgraph z\nq\nend\nq --> z').nodes,
  ).toHaveLength(2);
});

test('each drawing has a page of its own size, and words in it are only words', () => {
  const html = printPage({
    kind: 'drawings',
    name: 'x',
    drawings: [
      { look: { theme: 'plain' }, diagram: 'flowchart TD\na["<script>1</script>"]' },
      {
        look: { theme: 'plain' },
        chart: { type: 'bar', labels: ['A'], series: [{ name: '', values: [1] }] },
      },
    ],
  });
  expect(html).toContain('@page d1 { size: 1200px 600px');
  expect(html).not.toContain('<script');
});
