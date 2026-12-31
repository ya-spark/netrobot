import { randomUUID } from 'node:crypto';
import type { DocNode } from '@netrobot/api';
import { unzipSync, zipSync } from 'fflate';
import mammoth from 'mammoth';
import { decoded } from '../documents/extract.js';
import { cleaned } from './content.js';
import { type Picture, pictureType } from './pictures.js';

export interface FromWord {
  content: DocNode;
  pictures: (Picture & { id: string })[];
  /** For the person, in plain words. */
  leftOut: string[];
}

const mostUnpacked = 150 * 1024 * 1024;
const mostText = 40 * 1024 * 1024;
const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** Unpacks it with a limit, so that a small file cannot fill the memory. */
function unpacked(bytes: Uint8Array): Record<string, Uint8Array> {
  let size = 0;
  let isTooLarge = false;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        size += originalSize;
        isTooLarge ||= size > mostUnpacked || (name.endsWith('.xml') && originalSize > mostText);
        return !isTooLarge;
      },
    });
  } catch {
    throw bad('It could not be opened as a Word file. It may have a password.');
  }
  if (isTooLarge) throw bad('That file is too large.');
  if (!files['word/document.xml']) throw bad('That is not a Word file.');
  return files;
}

/** What a document has that artefacts have no place for. */
function missing(files: Record<string, Uint8Array>): string[] {
  const text = (name: string) => (files[name] ? new TextDecoder().decode(files[name]) : '');
  const xml = text('word/document.xml');
  const has = (pattern: RegExp) => Object.keys(files).some((name) => pattern.test(name));
  const words = (pattern: RegExp) =>
    Object.keys(files).some((name) => pattern.test(name) && /<w:t[ >]/.test(text(name)));
  return [
    [words(/^word\/(header|footer)\d*\.xml$/), 'Headers and footers'],
    [has(/^word\/comments\.xml$/), 'Comments'],
    [/<w:(ins|del) /.test(xml), 'Marks of tracked changes. The new text was kept.'],
    [/<w:(color w:val="(?!auto|000000)|highlight |rFonts )/.test(xml), 'Colours and fonts'],
    [/<w:(gridSpan|vMerge)/.test(xml), 'Joined table cells, which are now separate'],
    [has(/^word\/charts\//), 'Charts'],
    [/<(w:txbxContent|wps:wsp)/.test(xml), 'Shapes and the place of text boxes'],
    [/<m:oMath/.test(xml), 'Formulas'],
    [/<w:instrText[^>]*>\s*TOC /.test(xml), 'The links in the table of contents'],
    [has(/^word\/embeddings\//), 'Files inside the document'],
  ].flatMap(([found, what]) => (found ? [what as string] : []));
}

/** Reads a Word file into a document. */
export async function readWord(bytes: Uint8Array): Promise<FromWord> {
  const files = unpacked(bytes);
  const leftOut = missing(files);
  const pictures: FromWord['pictures'] = [];
  let lost = 0;
  const { value } = await mammoth
    .convertToHtml(
      { buffer: Buffer.from(zipSync(files, { level: 0 })) },
      {
        styleMap: ["br[type='page'] => hr.page:fresh"],
        convertImage: mammoth.images.imgElement(async (image) => {
          const bytes = new Uint8Array(await image.readAsArrayBuffer());
          const type = pictureType(bytes);
          if (!type) {
            lost++;
            return { src: '' };
          }
          const id = randomUUID();
          pictures.push({ id, type, bytes });
          return { src: `picture:${id}` };
        }),
      },
    )
    .catch(() => {
      throw bad('It could not be read as a Word file.');
    });
  if (lost > 0)
    leftOut.push(
      `${lost} ${lost === 1 ? 'picture' : 'pictures'} of a kind that browsers do not show`,
    );
  return { content: cleaned({ type: 'doc', content: fromHtml(value) }), pictures, leftOut };
}

const blocks: Record<string, string> = {
  p: 'paragraph',
  ul: 'bulletList',
  ol: 'orderedList',
  li: 'listItem',
  blockquote: 'blockquote',
  pre: 'codeBlock',
  table: 'table',
  tr: 'tableRow',
  th: 'tableHeader',
  td: 'tableCell',
};
const marks: Record<string, string> = {
  strong: 'bold',
  b: 'bold',
  em: 'italic',
  i: 'italic',
  s: 'strike',
};

/** The HTML that mammoth writes, which is always well formed. */
function fromHtml(html: string): DocNode[] {
  const root: DocNode = { type: 'doc', content: [] };
  const open: { tag: string; node?: DocNode; mark?: NonNullable<DocNode['marks']>[number] }[] = [
    { tag: '', node: root },
  ];
  const here = () => open.findLast(({ node }) => node)!.node!;
  const put = (node: DocNode) => (here().content ??= []).push(node);
  for (const [, end, tag, rest = '', text] of html.matchAll(
    /<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/g,
  )) {
    if (text !== undefined) {
      // The head of a table is bold already.
      const inHead = open.some(({ tag }) => tag === 'th');
      const on = open.flatMap(({ mark }) =>
        !mark || (inHead && mark.type === 'bold') ? [] : [mark],
      );
      put({ type: 'text', text: decoded(text), ...(on.length > 0 && { marks: on }) });
      continue;
    }
    if (end) {
      const at = open.findLastIndex((one) => one.tag === tag);
      if (at > 0) open.length = at;
      continue;
    }
    const attr = (name: string) => {
      const value = new RegExp(` ${name}="([^"]*)"`).exec(rest)?.[1];
      return value === undefined ? undefined : decoded(value);
    };
    const heading = /^h([1-6])$/.exec(tag!);
    if (tag === 'br') put({ type: 'hardBreak' });
    else if (tag === 'hr') put({ type: attr('class') === 'page' ? 'pageBreak' : 'horizontalRule' });
    else if (tag === 'img') {
      const src = attr('src') ?? '';
      if (src.startsWith('picture:')) {
        put({ type: 'picture', attrs: { id: src.slice(8), alt: attr('alt') ?? '' } });
      }
    } else if (marks[tag!]) open.push({ tag: tag!, mark: { type: marks[tag!]! } });
    else if (tag === 'a') {
      const href = attr('href');
      open.push({ tag, ...(href && { mark: { type: 'link', attrs: { href } } }) });
    } else if (heading || blocks[tag!]) {
      const node: DocNode = heading
        ? { type: 'heading', attrs: { level: Math.min(Number(heading[1]), 4) } }
        : { type: blocks[tag!]! };
      put(node);
      open.push({ tag: tag!, node });
      // A cell over more columns takes up as many here.
      for (let n = 1; n < Math.min(Number(attr('colspan') ?? 1), 60); n++) {
        open.at(-2)!.node!.content!.push({ type: node.type });
      }
    } else open.push({ tag: tag! });
  }
  return split(root.content!);
}

const isAlone = ({ type }: DocNode) => type === 'picture' || type === 'pageBreak';

/** Word keeps pictures and page breaks inside a line of text. Here they stand by themselves. */
function split(nodes: DocNode[]): DocNode[] {
  return nodes.flatMap((node): DocNode[] => {
    if (!node.content) return [node];
    if (node.type !== 'paragraph' && node.type !== 'heading') {
      return [{ ...node, content: split(node.content) }];
    }
    if (!node.content.some(isAlone)) return [node];
    const all: DocNode[] = [];
    for (const part of node.content) {
      const last = all.at(-1);
      if (isAlone(part)) all.push(part);
      else if (last?.type === node.type) last.content!.push(part);
      else all.push({ ...node, content: [part] });
    }
    return all;
  });
}
