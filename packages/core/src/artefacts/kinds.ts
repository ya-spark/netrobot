import type { ArtefactContent, Deck, DocNode, Sheet } from '@netrobot/api';
import { brandOf } from './brand.js';
import { cleaned, emptyDocument, picturesIn, wordsIn } from './content.js';
import { diagramsOn, type Drawing, drawingsIn } from './drawings.js';
import { cleanDeck, deckText, deckWords, emptyDeck } from './deck.js';
import { toMarkdown } from './markdown.js';
import type { Picture } from './pictures.js';
import { cleanSheet, emptySheet, sheetText, sheetWords } from './sheet.js';

export type ArtefactKind = 'document' | 'slides' | 'sheet';

/** All that is not the same for every kind of artefact. */
export interface Kind {
  untitled: string;
  /** The file it is saved as. */
  ending: string;
  type: string;
  empty(): ArtefactContent;
  /** With only what is known and harmless. */
  clean(given: unknown): ArtefactContent;
  words(content: ArtefactContent): string;
  /** As agents read it. */
  text(content: ArtefactContent): string;
  /** The ids of its pictures. */
  pictures(content: ArtefactContent): string[];
  /** Without the pictures that are not in this list. */
  withOnly(content: ArtefactContent, ids: string[]): ArtefactContent;
  /** Which of its parts or slides were not in the one before. */
  differing(before: ArtefactContent, after: ArtefactContent): number[];
  /** What its file needs as pictures too. They come with its own ones, under their ids. */
  drawings(content: ArtefactContent): Drawing[];
  write(
    name: string,
    content: ArtefactContent,
    pictures: Map<string, Picture>,
  ): Promise<Uint8Array>;
  /** By the endings of the files it can read. */
  read: Record<
    string,
    (bytes: Uint8Array) => Promise<{
      content: ArtefactContent;
      pictures: (Picture & { id: string })[];
      leftOut: string[];
    }>
  >;
}

/** Which of these were not there before, from the first one. */
function news(before: unknown[], after: unknown[]): number[] {
  const left = new Map<string, number>();
  for (const part of before) {
    const key = JSON.stringify(part);
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return after.flatMap((part, at) => {
    const key = JSON.stringify(part);
    const count = left.get(key) ?? 0;
    if (count > 0) left.set(key, count - 1);
    return count > 0 ? [] : [at];
  });
}

const without = (node: DocNode, ids: string[]): DocNode => ({
  ...node,
  ...(node.content && {
    content: node.content
      .filter(({ type, attrs }) => type !== 'picture' || ids.includes(String(attrs!['id'])))
      .map((one) => without(one, ids)),
  }),
});

// The kind of a row says which of these its content is.
const doc = (content: ArtefactContent) => content as DocNode;
const deck = (content: ArtefactContent) => content as Deck;
const sheet = (content: ArtefactContent) => content as Sheet;

const logo = (kind: ArtefactKind, content: ArtefactContent) => {
  const { logo } = brandOf(kind, content) ?? {};
  return logo ? [logo] : [];
};

/** All cells, each with its place. */
const cellsIn = ({ tabs }: Sheet) =>
  tabs.flatMap(({ id, cells }) =>
    Object.entries(cells).map(([name, { in: typed, look }]) => [id, name, typed, look]),
  );

export const artefactKinds: Record<ArtefactKind, Kind> = {
  document: {
    untitled: 'Untitled document',
    ending: '.docx',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    empty: emptyDocument,
    clean: cleaned,
    words: (content) => wordsIn(doc(content)),
    text: (content) => toMarkdown(doc(content)),
    pictures: (content) => [...picturesIn(doc(content)), ...logo('document', content)],
    withOnly: (content, ids) => cleaned(without(doc(content), ids)),
    drawings: (content) => drawingsIn(doc(content)),
    differing: (before, after) => news(doc(before).content ?? [], doc(after).content ?? []),
    // These are large, so they are loaded only when they are needed.
    write: async (name, content, pictures) =>
      (await import('./write-word.js')).writeWord(name, doc(content), pictures),
    read: { '.docx': async (bytes) => (await import('./read-word.js')).readWord(bytes) },
  },
  slides: {
    untitled: 'Untitled slides',
    ending: '.pptx',
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    empty: emptyDeck,
    clean: cleanDeck,
    words: (content) => deckWords(deck(content)),
    text: (content) => deckText(deck(content)),
    pictures: (content) => [
      ...deck(content).slides.flatMap(({ picture }) => picture?.id ?? []),
      ...logo('slides', content),
    ],
    withOnly: (content, ids) => ({
      ...deck(content),
      slides: deck(content).slides.map((slide) => {
        const { picture, ...rest } = slide;
        return !picture || ids.includes(picture.id) ? slide : rest;
      }),
    }),
    drawings: (content) => diagramsOn(deck(content)),
    differing: (before, after) => news(deck(before).slides, deck(after).slides),
    write: async (name, content, pictures) =>
      (await import('./write-powerpoint.js')).writePowerPoint(name, deck(content), pictures),
    read: {
      '.pptx': async (bytes) => (await import('./read-powerpoint.js')).readPowerPoint(bytes),
    },
  },
  sheet: {
    untitled: 'Untitled sheet',
    ending: '.xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    empty: emptySheet,
    clean: cleanSheet,
    words: (content) => sheetWords(sheet(content)),
    text: (content) => sheetText(sheet(content)),
    pictures: (content) => logo('sheet', content),
    withOnly: (content) => content,
    drawings: () => [],
    differing: (before, after) => news(cellsIn(sheet(before)), cellsIn(sheet(after))),
    write: async (_, content) => (await import('./write-excel.js')).writeExcel(sheet(content)),
    read: {
      '.xlsx': async (bytes) => (await import('./read-excel.js')).readExcel(bytes),
      '.xlsm': async (bytes) => (await import('./read-excel.js')).readExcel(bytes),
      '.csv': async (bytes) => (await import('./read-excel.js')).readCsv(bytes),
    },
  },
};
