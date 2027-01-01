import { Graph, layout } from '@dagrejs/dagre';
import type { DiagramGroup, DiagramLine, DiagramNode, Flow } from '@netrobot/api';

interface Spot {
  x: number;
  y: number;
}
interface Size {
  w: number;
  h: number;
}
/** With its left upper corner. */
export type Area = Spot & Size;

export const letters = { size: 14, line: 19, small: 12, smallLine: 16 };

/** About how wide a letter is, as a share of its size. Where this runs there can be no screen. */
function widthOf(letter: string): number {
  if (/[ijl.,:;'|!()[\]ftI ]/.test(letter)) return 0.32;
  if (/[mwMW@%]/.test(letter)) return 0.9;
  if (/[A-Z&]/.test(letter)) return 0.68;
  // Signs of Chinese, Japanese and Korean, and pictures, are as wide as they are high.
  return letter.codePointAt(0)! > 0x2e7f ? 1.02 : 0.56;
}
export const wide = (text: string, size: number) =>
  [...text].reduce((sum, letter) => sum + widthOf(letter), 0) * size;

/** Words in lines that are not wider than this. */
export function wrapped(text: string, most: number, size: number): string[] {
  return text.split('\n').flatMap((line) => {
    const lines: string[] = [];
    let now = '';
    for (const word of line.split(' ').flatMap((one) => pieces(one, most, size))) {
      const next = now === '' ? word : `${now} ${word}`;
      if (now !== '' && wide(next, size) > most) {
        lines.push(now);
        now = word;
      } else now = next;
    }
    return [...lines, now];
  });
}

/** A word that is too long by itself is cut. */
function pieces(word: string, most: number, size: number): string[] {
  if (wide(word, size) <= most) return [word];
  const all = [''];
  for (const letter of word) {
    if (wide(all.at(-1)! + letter, size) > most) all.push('');
    all[all.length - 1] += letter;
  }
  return all;
}

export interface PlacedNode extends Area {
  node: DiagramNode;
  lines: string[];
  /** How many of the lines are the name, if there is something below it. */
  heads: number;
}
export interface PlacedLine {
  line: DiagramLine;
  path: string;
  /** The heads of the arrows, as the corners of each. */
  heads: string[];
  label?: Area & { lines: string[] };
  /** It lies in a group. */
  isInside: boolean;
}
export interface PlacedGroup extends Area {
  group: DiagramGroup;
  lines: string[];
}
export interface FlowScene extends Area {
  nodes: PlacedNode[];
  lines: PlacedLine[];
  groups: PlacedGroup[];
}

function sizeOf({ text, shape }: DiagramNode): Size & Pick<PlacedNode, 'lines' | 'heads'> {
  const { size, line } = letters;
  const most = shape === 'question' || shape === 'circle' ? 130 : 180;
  const lines = wrapped(text, most, size);
  const heads = text.includes('\n') ? wrapped(text.split('\n')[0]!, most, size).length : 0;
  const w = Math.max(...lines.map((one) => wide(one, size))) * 1.05;
  const h = lines.length * line;
  const made = { lines, heads };
  switch (shape) {
    case 'question': {
      const all = w + 1.7 * h + 24;
      return { ...made, w: all, h: Math.max(54, h / (1 - w / all) + 6) };
    }
    case 'circle': {
      const all = Math.hypot(w, h) + 18;
      return { ...made, w: all, h: all };
    }
    case 'store':
      return { ...made, w: Math.max(70, w + 30), h: h + 34 };
    case 'step':
      return { ...made, w: w + 48, h: h + 20 };
    default:
      return { ...made, w: Math.max(64, w + (shape === 'part' ? 44 : 30)), h: h + 20 };
  }
}

const middle = ({ x, y, w, h }: Area): Spot => ({ x: x + w / 2, y: y + h / 2 });

/** Where a line from outside meets a shape that is not as its corners are. */
function edgeOf(area: PlacedNode, from: Spot, given: Spot): Spot {
  const { shape } = area.node;
  if (shape !== 'question' && shape !== 'circle') return given;
  const at = middle(area);
  const [dx, dy] = [from.x - at.x, from.y - at.y];
  if (dx === 0 && dy === 0) return given;
  const share =
    shape === 'circle'
      ? area.w / 2 / Math.hypot(dx, dy)
      : 1 / (Math.abs(dx) / (area.w / 2) + Math.abs(dy) / (area.h / 2));
  return { x: at.x + dx * share, y: at.y + dy * share };
}

const isInside = ({ x, y }: Spot, area: Area) =>
  x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h;

/** The part of a line that lies before this group, which it ends at. */
function before(points: Spot[], area: Area): Spot[] {
  const at = points.findIndex((point) => isInside(point, area));
  if (at < 1) return points;
  let [out, into] = [points[at - 1]!, points[at]!];
  // Halving it is enough to find where it goes in.
  for (let n = 0; n < 20; n++) {
    const half = { x: (out.x + into.x) / 2, y: (out.y + into.y) / 2 };
    if (isInside(half, area)) into = half;
    else out = half;
  }
  return [...points.slice(0, at), into];
}

const n = (value: number) => String(Math.round(value * 10) / 10);
const at = ({ x, y }: Spot) => `${n(x)} ${n(y)}`;

/** The end of a line, a little shorter for the head of its arrow, and the corners of that. */
function arrow(points: Spot[]): { points: Spot[]; head: string } {
  const [from, tip] = [points.at(-2)!, points.at(-1)!];
  const far = Math.hypot(tip.x - from.x, tip.y - from.y) || 1;
  const [dx, dy] = [(tip.x - from.x) / far, (tip.y - from.y) / far];
  const back = { x: tip.x - dx * 9, y: tip.y - dy * 9 };
  const side = (by: number) => at({ x: back.x - dy * by, y: back.y + dx * by });
  const end = { x: tip.x - dx * Math.min(8, far / 2), y: tip.y - dy * Math.min(8, far / 2) };
  return { points: [...points.slice(0, -1), end], head: `M${at(tip)}L${side(4.5)}L${side(-4.5)}Z` };
}

/** Round where it turns. */
function curve(points: Spot[]): string {
  const half = (a: Spot, b: Spot) => at({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const turns = points.slice(1, -1).map((point, n, all) => {
    const next = all[n + 1] ?? points.at(-1)!;
    return `Q${at(point)} ${half(point, next)}`;
  });
  const begins = points.length > 2 ? `L${half(points[0]!, points[1]!)}` : '';
  return `M${at(points[0]!)}${begins}${turns.join('')}L${at(points.at(-1)!)}`;
}

const ways = { down: 'TB', up: 'BT', right: 'LR', left: 'RL' } as const;
const room = 14;
const title = 24;

/** Finds a place for everything, so that lines cross as little as possible. */
export function flowScene(flow: Flow): FlowScene {
  const graph = new Graph({ compound: true, multigraph: true });
  const isLying = flow.direction === 'right' || flow.direction === 'left';
  graph.setGraph({
    rankdir: ways[flow.direction],
    nodesep: flow.groups.length > 0 ? 42 : 30,
    ranksep: isLying ? 56 : 46,
    edgesep: 18,
  });
  graph.setDefaultEdgeLabel(() => ({}));

  const sizes = new Map(flow.nodes.map((node) => [node.id, sizeOf(node)]));
  for (const { id } of flow.nodes) {
    const { w, h } = sizes.get(id)!;
    graph.setNode(id, { width: w, height: h });
  }
  // The first and the last box in a group, for lines that go to the group itself.
  const inside = new Map<string, string[]>();
  const parents = new Map(flow.groups.map(({ id, group }) => [id, group]));
  for (const { id, group } of flow.nodes) {
    const seen = new Set<string>();
    for (let one = group; one !== undefined && !seen.has(one); one = parents.get(one)) {
      seen.add(one);
      inside.set(one, [...(inside.get(one) ?? []), id]);
    }
  }
  const groups = flow.groups.filter(({ id }) => inside.has(id));
  const key = (id: string) => `group ${id}`;
  for (const { id } of groups) graph.setNode(key(id), {});
  for (const { id, group } of groups) if (group !== undefined) graph.setParent(key(id), key(group));
  for (const { id, group } of flow.nodes) if (group !== undefined) graph.setParent(id, key(group));

  const known = (id: string, last: boolean) =>
    sizes.has(id) ? id : last ? inside.get(id)?.at(-1) : inside.get(id)?.[0];
  const drawn = flow.lines.flatMap((line, at) => {
    const [from, to] = [known(line.from, true), known(line.to, false)];
    if (from === undefined || to === undefined) return [];
    const lines = line.text === '' ? [] : wrapped(line.text, 130, letters.small);
    const size = {
      width: lines.length ? Math.max(...lines.map((one) => wide(one, letters.small))) + 12 : 0,
      height: lines.length * letters.smallLine + (lines.length ? 4 : 0),
    };
    return [{ line, from, to, lines, size, name: String(at) }];
  });
  // The library puts what is joined last first, and people expect the order in which they wrote it.
  for (const { from, to, size, name } of drawn.toReversed()) {
    graph.setEdge(from, to, { ...size, labelpos: 'c' }, name);
  }
  layout(graph);

  const nodes = flow.nodes.map((node): PlacedNode => {
    const { x, y } = graph.node(node.id) as Spot;
    const size = sizes.get(node.id)!;
    return { node, ...size, x: x - size.w / 2, y: y - size.h / 2 };
  });
  const placed = new Map(nodes.map((one) => [one.node.id, one]));

  // From the inner ones to the outer ones, each around what is in it.
  const areas = new Map<string, PlacedGroup>();
  const around = (group: DiagramGroup): PlacedGroup => {
    const done = areas.get(group.id);
    if (done) return done;
    const all: Area[] = [
      ...nodes.filter(({ node }) => node.group === group.id),
      ...groups.filter((one) => one.group === group.id).map(around),
    ];
    const lines = group.text === '' ? [] : [group.text];
    const [left, top] = [Math.min(...all.map(({ x }) => x)), Math.min(...all.map(({ y }) => y))];
    const right = Math.max(
      ...all.map(({ x, w }) => x + w),
      left + wide(group.text, letters.small) * 1.1,
    );
    const bottom = Math.max(...all.map(({ y, h }) => y + h));
    const above = room + (lines.length > 0 ? title - 6 : 0);
    const made = {
      ...{ group, lines, x: left - room, y: top - above },
      ...{ w: right - left + 2 * room, h: bottom - top + room + above },
    };
    areas.set(group.id, made);
    return made;
  };
  groups.forEach(around);

  const groupOf = new Map([...flow.nodes, ...flow.groups].map(({ id, group }) => [id, group]));
  const lines = drawn.map(({ line, from, to, lines, size, name }): PlacedLine => {
    const edge = graph.edge(from, to, name) as Spot & { points: Spot[] };
    let points = edge.points.map(({ x, y }) => ({ x, y }));
    points[0] = edgeOf(placed.get(from)!, points[1]!, points[0]!);
    points[points.length - 1] = edgeOf(placed.get(to)!, points.at(-2)!, points.at(-1)!);
    const [start, end] = [areas.get(line.from), areas.get(line.to)];
    if (end && !sizes.has(line.to)) points = before(points, end);
    if (start && !sizes.has(line.from)) points = before(points.toReversed(), start).toReversed();
    const heads: string[] = [];
    if (line.arrows[1]) {
      const made = arrow(points);
      heads.push(made.head);
      points = made.points;
    }
    if (line.arrows[0]) {
      const made = arrow(points.toReversed());
      heads.push(made.head);
      points = made.points.toReversed();
    }
    const { width: w, height: h } = size;
    return {
      ...{ line, path: curve(points), heads },
      isInside: groupOf.get(line.from) !== undefined && groupOf.get(line.to) !== undefined,
      ...(lines.length > 0 && { label: { lines, w, h, x: edge.x - w / 2, y: edge.y - h / 2 } }),
    };
  });

  const everything: Area[] = [
    ...nodes,
    ...areas.values(),
    ...lines.flatMap(({ label }) => (label ? [label] : [])),
    ...drawn.flatMap(({ from, to, name }) =>
      (graph.edge(from, to, name) as { points: Spot[] }).points.map((one) => ({
        ...{ x: one.x, y: one.y, w: 0, h: 0 },
      })),
    ),
  ];
  const [left, top] = [
    Math.min(...everything.map(({ x }) => x)) - 2,
    Math.min(...everything.map(({ y }) => y)) - 2,
  ];
  return {
    ...{ nodes, lines, groups: groups.map(({ id }) => areas.get(id)!) },
    ...{ x: left, y: top },
    w: Math.max(...everything.map(({ x, w }) => x + w)) - left + 2,
    h: Math.max(...everything.map(({ y, h }) => y + h)) - top + 2,
  };
}
