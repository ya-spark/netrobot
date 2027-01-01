import { randomUUID } from 'node:crypto';
import {
  type Deck,
  diagramWords,
  linesOf,
  mostDiagramText,
  type Slide,
  type SlideChart,
  slideLayouts,
  type SlideLook,
  slideThemes,
} from '@netrobot/api';
import { cleanBrand } from './brand.js';

const mostSlides = 200;
const mostText = 10_000;

type Given = Record<string, unknown>;
const given = (value: unknown): Given =>
  typeof value === 'object' && value !== null ? (value as Given) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown, most = mostText): string =>
  typeof value === 'string'
    ? value.replaceAll('\r\n', '\n').slice(0, most)
    : typeof value === 'number'
      ? String(value)
      : '';

const newSlide = (): Slide => ({
  id: randomUUID(),
  layout: 'title',
  title: '',
  text: '',
  notes: '',
});
export const emptyDeck = (): Deck => ({ theme: 'plain', slides: [newSlide()] });

export function chartFrom(value: unknown): SlideChart {
  const { type, labels, series } = given(value);
  const names = list(labels)
    .slice(0, 60)
    .map((label) => text(label, 100));
  return {
    type: type === 'line' || type === 'pie' ? type : 'bar',
    labels: names,
    series: list(series)
      // More would need colours that cannot be told apart.
      .slice(0, 8)
      .map(given)
      .map((one) => ({
        name: text(one['name'], 100),
        values: names.map((_, at) => {
          const value = Number(list(one['values'])[at]);
          return Number.isFinite(value) ? value : 0;
        }),
      })),
  };
}

function tableFrom(value: unknown): string[][] {
  const rows = list(value)
    .slice(0, 60)
    .map((row) => list(row).slice(0, 12))
    .map((row) => row.map((cell) => text(cell, 1000)));
  const wide = Math.max(1, ...rows.map((row) => row.length));
  return rows.map((row) => [...row, ...Array<string>(wide - row.length).fill('')]);
}

function numbersFrom(value: unknown): Pick<Slide, 'numbers'> {
  const { sheet, part, cells, name } = given(value);
  const which = part ?? cells;
  if (typeof sheet !== 'string' || typeof which !== 'string' || !sheet || !which) return {};
  const ref = { sheet: sheet.slice(0, 300), part: which.slice(0, 300) };
  return { numbers: { ...ref, ...(typeof name === 'string' && { name: name.slice(0, 300) }) } };
}

/** One slide with only what the editor and the file know, whoever it came from. */
export function cleanSlide(value: unknown): Slide {
  const slide = given(value);
  const { id, layout, picture } = slide;
  const { id: pictureId, alt } = given(picture);
  const hasPicture = typeof pictureId === 'string' && /^[\w-]{1,60}$/.test(pictureId);
  return {
    id: typeof id === 'string' && /^[\w-]{1,60}$/.test(id) ? id : randomUUID(),
    layout: slideLayouts.find((one) => one === layout) ?? 'text',
    title: text(slide['title'], 500).replaceAll('\n', ' '),
    text: text(slide['text']),
    ...(typeof slide['more'] === 'string' && { more: text(slide['more']) }),
    ...(hasPicture && { picture: { id: pictureId, alt: text(alt, 500) } }),
    ...((Array.isArray(slide['table']) || layout === 'table') && {
      table: tableFrom(slide['table']),
    }),
    ...((slide['chart'] !== undefined || layout === 'chart') && {
      chart: chartFrom(slide['chart']),
    }),
    ...((typeof slide['diagram'] === 'string' || layout === 'diagram') && {
      diagram: text(slide['diagram'], mostDiagramText),
    }),
    ...numbersFrom(slide['numbers']),
    notes: text(slide['notes']),
  };
}

const colour = /^#[0-9a-f]{6}$/i;
function lookFrom(value: unknown): SlideLook | undefined {
  const { back, text, accent, font } = given(value);
  if (![back, text, accent].every((one) => typeof one === 'string' && colour.test(one))) return;
  const isFont = typeof font === 'string' && /^[\p{L}\p{N} _-]{1,60}$/u.test(font);
  return { back, text, accent, font: isFont ? font : 'Calibri' } as SlideLook;
}

export function cleanDeck(value: unknown): Deck {
  const deck = given(value);
  const own = lookFrom(deck['own']);
  const theme = deck['theme'];
  const brand = cleanBrand(deck['brand']);
  const known = new Set<string>();
  const slides = list(deck['slides'])
    .slice(0, mostSlides)
    .map(cleanSlide)
    .map((slide) => {
      const one = known.has(slide.id) ? { ...slide, id: randomUUID() } : slide;
      known.add(one.id);
      return one;
    });
  return {
    theme:
      (theme === 'own' && own) || theme === 'brand'
        ? theme
        : typeof theme === 'string' && Object.hasOwn(slideThemes, theme)
          ? (theme as Deck['theme'])
          : 'plain',
    ...(own && { own }),
    ...(brand && { brand }),
    slides: slides.length > 0 ? slides : [newSlide()],
  };
}

const plainText = (value: string) =>
  linesOf(value)
    .map(({ runs }) => runs.map((run) => run.text).join(''))
    .join('\n');

/** Every word on the slides. */
export const deckWords = ({ slides }: Deck): string =>
  slides
    .map(({ title, text, more = '', table = [], chart, diagram = '', notes }) =>
      [
        title,
        plainText(text),
        plainText(more),
        ...table.map((row) => row.join('  ')),
        ...(chart?.labels ?? []),
        diagram && diagramWords(diagram),
        notes,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');

/** As an agent reads and writes it: without what is empty, and without its id. */
function shortSlide(slide: Slide): string {
  const { id: _, layout, table, chart, diagram, picture, more, numbers, ...rest } = slide;
  const said = Object.entries(rest).filter(([, value]) => value !== '');
  return JSON.stringify({
    layout,
    ...Object.fromEntries(said),
    ...(layout === 'two' && { more }),
    ...(layout === 'table' && { table }),
    ...(layout === 'chart' && { chart }),
    ...(layout === 'diagram' && { diagram }),
    ...(numbers && (layout === 'table' || layout === 'chart') && { numbers }),
    ...(picture && layout === 'picture' && { picture }),
  });
}

export const deckText = ({ theme, slides }: Deck): string =>
  [`Theme: ${theme}`, ...slides.map((slide, at) => `Slide ${at + 1}: ${shortSlide(slide)}`)].join(
    '\n',
  );

export type SlideChange =
  | { do: 'replace'; slide: number; content: unknown }
  | { do: 'add_after'; slide: number; content: unknown }
  | { do: 'remove'; slide: number };

/** What a model often forgets to say again is kept. */
const replacing = ({ id, notes, picture }: Slide, content: Given): Slide =>
  cleanSlide({
    ...{ notes, picture },
    ...content,
    id,
  });

/**
 * Changes slides by their numbers, which are those from before any of the changes. Says so if a
 * number is not there.
 */
export function changedDeck(deck: Deck, changes: SlideChange[]): Deck | 'missing' {
  const isThere = ({ do: what, slide }: SlideChange) =>
    Number.isInteger(slide) &&
    slide >= (what === 'add_after' ? 0 : 1) &&
    slide <= deck.slides.length;
  if (!changes.every(isThere)) return 'missing';
  const added = (after: number) =>
    changes.flatMap((change) =>
      change.do === 'add_after' && change.slide === after ? [cleanSlide(change.content)] : [],
    );
  const slides = deck.slides.flatMap((slide, at) => {
    const own = changes.filter(({ slide }) => slide === at + 1);
    const next = own.findLast((change) => change.do === 'replace');
    const kept = own.some((change) => change.do === 'remove')
      ? []
      : [next ? replacing(slide, given(next.content)) : slide];
    return [...kept, ...added(at + 1)];
  });
  return cleanDeck({ ...deck, slides: [...added(0), ...slides] });
}
