import type { Json } from '@netro-runtime/contracts';
import {
  type ArtefactContent,
  type Deck,
  type DocNode,
  type SheetCell,
  shownIn,
  type Slide,
  type SlideChart,
} from '@netrobot/api';
import { chartIn } from './content.js';
import type { ArtefactKind } from './kinds.js';
import { tableOf } from './sheet.js';

/**
 * Cells of a sheet in a document or on a slide. An agent can give a name of a sheet in place of its
 * id, and cells such as "Prices!B2:C5" in place of the id of a part. Both become ids.
 */
export interface NumbersRef {
  sheet: string;
  part: string;
}
/** What is there now. */
export interface Numbers extends NumbersRef {
  name: string;
  rows: SheetCell[][];
  values: () => (number | undefined)[][];
}

export const refKey = ({ sheet, part }: NumbersRef) => `${sheet}/${part}`;

const refOf = ({ attrs = {} }: DocNode): NumbersRef => ({
  sheet: String(attrs['sheet']),
  part: String(attrs['part']),
});

/** A chart can also have numbers of its own. */
const follows = ({ type, attrs }: DocNode) =>
  type === 'numbers' || (type === 'chart' && !!attrs?.['sheet']);

/** All cells of sheets that are shown in it. */
export function numbersIn(kind: ArtefactKind, content: ArtefactContent): NumbersRef[] {
  if (kind === 'sheet') return [];
  if (kind === 'slides') {
    return (content as Deck).slides.flatMap(({ numbers }) => (numbers ? [numbers] : []));
  }
  const inside = (node: DocNode): NumbersRef[] =>
    follows(node) ? [refOf(node)] : (node.content ?? []).flatMap(inside);
  return inside(content as DocNode);
}

const hasValues = (node: DocNode) => node.type === 'chart' && chartIn(node).series.length > 0;

function nodeWith(node: DocNode, found: Map<string, Numbers>): DocNode[] {
  if (!follows(node)) {
    return [
      {
        ...node,
        ...(node.content && { content: node.content.flatMap((one) => nodeWith(one, found)) }),
      },
    ];
  }
  const now = found.get(refKey(refOf(node)));
  // What is gone keeps what it showed last.
  if (!now) return node.content?.length || (node.attrs!['name'] && hasValues(node)) ? [node] : [];
  const attrs: Record<string, Json> = { sheet: now.sheet, part: now.part, name: now.name };
  if (node.type === 'chart') {
    const chart = { type: chartIn(node).type, ...chartOf(now) };
    return [{ type: 'chart', attrs: { chart: chart as unknown as Json, ...attrs } }];
  }
  return [{ type: 'numbers', attrs, content: [tableOf(now.rows)] }];
}

/** The first row and the first column are names, unless they are numbers themselves. */
function chartOf({ rows, ...now }: Numbers): Pick<SlideChart, 'labels' | 'series'> {
  const values = now.values();
  const hasHead = rows.length > 1 && values[0]!.slice(1).every((value) => value === undefined);
  const hasNames = rows[0]!.length > 1 && values.slice(1).every(([first]) => first === undefined);
  const [from, left] = [hasHead ? 1 : 0, hasNames ? 1 : 0];
  const columns = rows[0]!.map((_, at) => at).slice(left);
  return {
    labels: rows.slice(from).map((row, at) => (hasNames ? shownIn(row[0]) : String(at + 1))),
    series: columns.map((column) => ({
      name: hasHead ? shownIn(rows[0]![column]) : '',
      values: values.slice(from).map((row) => row[column] ?? 0),
    })),
  };
}

function slideWith(slide: Slide, found: Map<string, Numbers>): Slide {
  const now = slide.numbers && found.get(refKey(slide.numbers));
  if (!now || now.rows.length === 0) {
    const { numbers, ...rest } = slide;
    // An agent can have made it up.
    return numbers?.name === undefined ? rest : slide;
  }
  const { sheet, part, name } = now;
  return {
    ...slide,
    numbers: { sheet, part, name },
    ...(slide.layout === 'chart'
      ? { chart: { type: slide.chart?.type ?? 'bar', ...chartOf(now) } }
      : { table: now.rows.map((row) => row.map(shownIn)) }),
  };
}

/** With what those cells show now. */
export function withNumbers(
  kind: ArtefactKind,
  content: ArtefactContent,
  found: Map<string, Numbers>,
): ArtefactContent {
  if (kind === 'sheet') return content;
  if (kind === 'slides') {
    const deck = content as Deck;
    return { ...deck, slides: deck.slides.map((slide) => slideWith(slide, found)) };
  }
  const [doc] = nodeWith(content as DocNode, found);
  return doc!.content?.length ? doc! : { ...doc!, content: [{ type: 'paragraph' }] };
}
