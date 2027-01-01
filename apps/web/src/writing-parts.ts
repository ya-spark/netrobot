import { type JSONContent, mergeAttributes, Node } from '@tiptap/core';
import { Extension } from '@tiptap/core';
import { Placeholder } from '@tiptap/extensions';
import { TableKit } from '@tiptap/extension-table';
import type { Node as Piece } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import type { CommentPlace, CommentThread } from '@netrobot/api';
import { served } from './base.js';
import { chartPart, diagramPart } from './DrawnParts.js';
import { words } from './words.js';

/** A picture on a line of its own. The document holds only its id. */
const picture = (artefactId: string, source: string) =>
  Node.create({
    name: 'picture',
    group: 'block',
    atom: true,
    draggable: true,
    addAttributes: () => ({ id: { default: '' }, alt: { default: '' } }),
    parseHTML: () => [
      {
        tag: 'img[data-picture]',
        getAttrs: (image) => ({
          id: image.getAttribute('data-picture'),
          alt: image.getAttribute('alt') ?? '',
        }),
      },
    ],
    renderHTML: ({ node }) => [
      'img',
      mergeAttributes({
        'data-picture': String(node.attrs['id']),
        alt: String(node.attrs['alt']),
        src: served(`/api/${source}/${artefactId}/pictures/${String(node.attrs['id'])}`),
      }),
    ],
  });

const pageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  parseHTML: () => [{ tag: 'div[data-page-break]' }],
  renderHTML: () => ['div', { 'data-page-break': '', 'data-label': words.pageBreak }],
});

/** Cells of a sheet. The server keeps the table in it as the sheet is, so nobody writes in it. */
const numbers = Node.create({
  name: 'numbers',
  group: 'block',
  content: 'table?',
  atom: true,
  isolating: true,
  draggable: true,
  addAttributes: () => {
    const attribute = (name: string) => ({
      default: '',
      parseHTML: (element: HTMLElement) => element.getAttribute(`data-${name}`) ?? '',
      renderHTML: (attrs: Record<string, unknown>) => ({ [`data-${name}`]: String(attrs[name]) }),
    });
    return { sheet: attribute('sheet'), part: attribute('part'), name: attribute('name') };
  },
  parseHTML: () => [{ tag: 'div[data-numbers]' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, {
      'data-numbers': '',
      contenteditable: 'false',
      title: String(node.attrs['name']),
    }),
    0,
  ],
});

/** Numbers stand at the right of their cell. */
const sides = Extension.create({
  name: 'sides',
  addGlobalAttributes: () => [
    {
      types: ['tableCell', 'tableHeader'],
      attributes: {
        align: {
          default: null,
          parseHTML: (cell) => cell.getAttribute('data-align'),
          renderHTML: ({ align }) => (align ? { 'data-align': String(align) } : {}),
        },
      },
    },
  ],
});

const marked = new PluginKey<DecorationSet>('new-parts');

/** Shows which parts of the document are new, until the person says yes or no. */
const newParts = Extension.create({
  name: 'newParts',
  addProseMirrorPlugins: () => [
    new Plugin({
      key: marked,
      state: {
        init: () => DecorationSet.empty,
        apply: (change, now) => {
          const wanted = change.getMeta(marked) as number[] | undefined;
          if (!wanted) return now.map(change.mapping, change.doc);
          const found: Decoration[] = [];
          change.doc.forEach((node, at, index) => {
            if (wanted.includes(index)) {
              found.push(Decoration.node(at, at + node.nodeSize, { class: 'new-part' }));
            }
          });
          return DecorationSet.create(change.doc, found);
        },
      },
      props: { decorations: (state) => marked.getState(state) },
    }),
  ],
});
export const markNew = marked;

/** All letters of a document in one line, and where in it each of them is. */
function lettersOf(doc: Piece): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  doc.descendants((node, place) => {
    if (node.isTextblock && text !== '') {
      text += '\n';
      at.push(place);
    }
    const letters = node.isText ? node.text! : node.type.name === 'hardBreak' ? ' ' : '';
    for (let n = 0; n < letters.length; n++) at.push(place + n);
    text += letters;
  });
  return { text, at };
}

/** What a comment on these letters remembers, to find them again. */
export function placeOf(doc: Piece, from: number, to: number): CommentPlace | undefined {
  const { text, at } = lettersOf(doc);
  const start = at.findIndex((place) => place >= from);
  const end = at.findLastIndex((place) => place < to) + 1;
  if (start === -1 || end <= start) return undefined;
  const quote = text.slice(start, end);
  if (quote.trim() === '') return undefined;
  return { quote: quote.slice(0, 2000), before: text.slice(Math.max(0, start - 60), start) };
}

/** Where the words of a comment are now. Of two the same, the one with the same words before it. */
export function findPlace(
  { text, at }: { text: string; at: number[] },
  { quote = '', before = '' }: CommentPlace,
): { from: number; to: number } | undefined {
  let best: { start: number; same: number } | undefined;
  for (let start = quote && text.indexOf(quote); start !== '' && start !== -1;) {
    let same = 0;
    while (same < before.length && text[start - 1 - same] === before.at(-1 - same)) same++;
    if (!best || same > best.same) best = { start, same };
    start = text.indexOf(quote, start + 1);
  }
  if (!best) return undefined;
  return { from: at[best.start]!, to: at[best.start + quote.length - 1]! + 1 };
}

interface Noted {
  threads: Pick<CommentThread, 'id' | 'place'>[];
  chosen: string | undefined;
  shown: DecorationSet;
}
export const notes = new PluginKey<Noted>('comments');

/** Marks the words that comments are about. */
const noted = Extension.create({
  name: 'noted',
  addProseMirrorPlugins: () => [
    new Plugin<Noted>({
      key: notes,
      state: {
        init: () => ({ threads: [], chosen: undefined, shown: DecorationSet.empty }),
        apply: (change, now) => {
          const wanted = change.getMeta(notes) as Omit<Noted, 'shown'> | undefined;
          if (!wanted && !change.docChanged) return now;
          const { threads, chosen } = wanted ?? now;
          // Words that are being changed keep their comment until the page is opened again.
          const before = now.shown.map(change.mapping, change.doc);
          const kept = new Map(
            before.find().map(({ from, to, spec }) => [String(spec['id']), { from, to }]),
          );
          const letters = lettersOf(change.doc);
          const found = threads.flatMap(({ id, place }) => {
            const spot = findPlace(letters, place) ?? kept.get(id);
            if (!spot || spot.to <= spot.from) return [];
            const look = { class: id === chosen ? 'noted chosen' : 'noted', 'data-thread': id };
            return [Decoration.inline(spot.from, spot.to, look, { id })];
          });
          return { threads, chosen, shown: DecorationSet.create(change.doc, found) };
        },
      },
      props: { decorations: (state) => notes.getState(state)?.shown },
    }),
  ],
});

/** Only what the server keeps, so that nothing is lost when it is saved. */
export const writingParts = (
  artefactId: string,
  /** Which addresses give its pictures to the one who is signed in. */
  source: 'artefacts' | 'shared' = 'artefacts',
) => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4] },
    underline: false,
    link: {
      openOnClick: false,
      defaultProtocol: 'https',
      protocols: ['http', 'https', 'mailto', 'tel'],
    },
  }),
  TableKit.configure({ table: { resizable: false } }),
  Placeholder.configure({ placeholder: words.startWriting }),
  picture(artefactId, source),
  pageBreak,
  numbers,
  chartPart,
  diagramPart,
  sides,
  newParts,
  noted,
];

export interface Heading {
  text: string;
  level: number;
  /** Which part of the document it is, from the first one. */
  at: number;
}

export const headingsIn = ({ content = [] }: JSONContent): Heading[] =>
  content.flatMap((node, at) => {
    const text = (node.content ?? []).map((one) => one.text ?? ' ').join('');
    return node.type === 'heading' && text.trim()
      ? [{ text, level: Number(node.attrs?.['level'] ?? 1), at }]
      : [];
  });

/** As a kind of picture that Word opens too. */
export async function forWord(file: File): Promise<Blob> {
  if (['image/png', 'image/jpeg', 'image/gif'].includes(file.type)) return file;
  const image = await createImageBitmap(file).catch(() => {
    throw new Error(words.notAPicture);
  });
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [image.width, image.height];
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return new Promise((done, fail) =>
    canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error(words.notAPicture)))),
  );
}
