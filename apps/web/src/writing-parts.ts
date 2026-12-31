import { type JSONContent, mergeAttributes, Node } from '@tiptap/core';
import { Extension } from '@tiptap/core';
import { Placeholder } from '@tiptap/extensions';
import { TableKit } from '@tiptap/extension-table';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import { served } from './base.js';
import { words } from './words.js';

/** A picture on a line of its own. The document holds only its id. */
const picture = (artefactId: string) =>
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
        src: served(`/api/artefacts/${artefactId}/pictures/${String(node.attrs['id'])}`),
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

/** Only what the server keeps, so that nothing is lost when it is saved. */
export const writingParts = (artefactId: string) => [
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
  picture(artefactId),
  pageBreak,
  newParts,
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
