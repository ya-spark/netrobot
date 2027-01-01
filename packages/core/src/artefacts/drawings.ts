import {
  boxesOf,
  type Deck,
  diagramFrom,
  type DocNode,
  isMistake,
  type SlideChart,
} from '@netrobot/api';
import { brandOf } from './brand.js';
import { chartIn } from './content.js';

/** Something to make a picture of, for files that can not hold it in another way. */
export interface Drawing {
  /** Under which the picture is found again. */
  id: string;
  /** Its colours and letters. */
  look: Pick<Deck, 'theme' | 'own' | 'brand'>;
  chart?: SlideChart;
  diagram?: string;
  /** The room it fills, in points. Else it is as large as it needs to be. */
  box?: { w: number; h: number };
}

const isDrawn = (text: string) => !isMistake(diagramFrom(text));

/** The same drawing twice is one picture. */
export const drawingId = (what: string | SlideChart) => `drawing ${JSON.stringify(what)}`;

const unique = (all: Drawing[]) => [...new Map(all.map((one) => [one.id, one])).values()];

/** The charts and diagrams of a document. One with a mistake in it stays text. */
export function drawingsIn(doc: DocNode): Drawing[] {
  const brand = brandOf('document', doc);
  const look: Drawing['look'] = brand
    ? { theme: 'brand', brand: { ...brand, back: '#ffffff' } }
    : { theme: 'plain' };
  const inside = (node: DocNode): Drawing[] => {
    if (node.type === 'chart') {
      const chart = chartIn(node);
      const isEmpty = chart.labels.length === 0 || chart.series.length === 0;
      return isEmpty ? [] : [{ id: drawingId(chart), look, chart }];
    }
    if (node.type === 'diagram') {
      const diagram = String(node.attrs!['text']);
      return isDrawn(diagram) ? [{ id: drawingId(diagram), look, diagram }] : [];
    }
    return (node.content ?? []).flatMap(inside);
  };
  return unique(inside(doc));
}

/** The diagrams on slides. Their charts are real ones in PowerPoint. */
export function diagramsOn({ slides, ...look }: Deck): Drawing[] {
  return slides.flatMap((slide): Drawing[] => {
    const { layout, diagram = '' } = slide;
    if (layout !== 'diagram' || !isDrawn(diagram)) return [];
    const { w, h } = boxesOf(slide).find(({ part }) => part === 'diagram')!;
    return [
      { id: drawingId(`${slide.id} ${diagram}`), look, diagram, box: { w: w * 72, h: h * 72 } },
    ];
  });
}
