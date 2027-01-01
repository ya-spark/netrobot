import type { Json } from '@netro-runtime/contracts';
import { type DocNode, diagramWords, mostDiagramText, type SlideChart } from '@netrobot/api';
import { chartFrom } from './deck.js';

type Mark = NonNullable<DocNode['marks']>[number];

const mostDepth = 24;
export const mostContent = 3_000_000;

const marks = ['bold', 'italic', 'strike', 'code', 'link'];
const inline = ['text', 'hardBreak'];
/** What each part can hold, if it is not text. */
const holds: Record<string, string[]> = {
  bulletList: ['listItem'],
  orderedList: ['listItem'],
  table: ['tableRow'],
  tableRow: ['tableHeader', 'tableCell'],
};
const withBlocks = ['doc', 'blockquote', 'listItem', 'tableHeader', 'tableCell'];
const withText = ['paragraph', 'heading', 'codeBlock'];
/** Cells of a sheet, as the table that they are now. */
const numbers = 'numbers';
const alone = ['picture', 'chart', 'diagram', 'pageBreak', 'horizontalRule'];

const isInline = ({ type }: DocNode) => inline.includes(type);
export const paragraph = (content: DocNode[] = []): DocNode => ({
  type: 'paragraph',
  ...(content.length > 0 && { content }),
});
export const emptyDocument = (): DocNode => ({ type: 'doc', content: [paragraph()] });

/** Only addresses that open a page or a new mail. */
export const safeLink = (href: unknown): string | undefined =>
  typeof href === 'string' && /^(https?:\/\/|mailto:|tel:)/i.test(href.trim())
    ? href.trim().slice(0, 2000)
    : undefined;

function cleanMarks(given: unknown): Mark[] {
  if (!Array.isArray(given)) return [];
  const kept: Mark[] = [];
  for (const { type, attrs } of given as Mark[]) {
    if (!marks.includes(type) || kept.some((mark) => mark.type === type)) continue;
    if (type !== 'link') kept.push({ type });
    else {
      const href = safeLink(attrs?.['href']);
      if (href) kept.push({ type, attrs: { href } });
    }
  }
  return kept.sort((a, b) => marks.indexOf(a.type) - marks.indexOf(b.type));
}

const whole = (value: Json | undefined, least: number, most: number, usual: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most
    ? value
    : usual;

/** Which cells of which sheet, and what they are called. */
const placeIn = (attrs: Record<string, Json>) => {
  const short = (name: string) =>
    typeof attrs[name] === 'string' ? attrs[name].slice(0, 300) : '';
  return { sheet: short('sheet'), part: short('part'), name: short('name') };
};

function attrsOf({ type, attrs = {} }: DocNode): DocNode['attrs'] {
  switch (type) {
    case 'heading':
      return { level: whole(attrs['level'], 1, 4, 4) };
    case 'orderedList':
      return { start: whole(attrs['start'], 0, 1_000_000, 1) };
    case 'codeBlock': {
      const { language } = attrs;
      const known = typeof language === 'string' && /^[\w+#.-]{1,30}$/.test(language);
      return { language: known ? language : null };
    }
    case 'picture':
      return {
        id: String(attrs['id']),
        alt: typeof attrs['alt'] === 'string' ? attrs['alt'].slice(0, 500) : '',
      };
    case 'tableHeader':
    case 'tableCell':
      return attrs['align'] === 'right' ? { align: 'right' } : undefined;
    case 'diagram': {
      const { text } = attrs;
      return { text: typeof text === 'string' ? text.slice(0, mostDiagramText) : '' };
    }
    case 'chart':
      return { chart: chartFrom(attrs['chart']) as unknown as Json, ...placeIn(attrs) };
    case numbers:
      return placeIn(attrs);
    default:
      return undefined;
  }
}

/** The text and the breaks in it, whatever else they lie in. Text with the same marks is one. */
function textIn(nodes: DocNode[], plain: boolean): DocNode[] {
  const all: DocNode[] = [];
  for (const node of textParts(nodes, plain)) {
    const last = all.at(-1);
    const same =
      last?.type === 'text' &&
      node.type === 'text' &&
      JSON.stringify(last.marks) === JSON.stringify(node.marks);
    if (same) last.text += node.text!;
    else all.push(node);
  }
  return all;
}

function textParts(nodes: DocNode[], plain: boolean): DocNode[] {
  return nodes.flatMap((node): DocNode[] => {
    if (node.type === 'hardBreak') return plain ? [{ type: 'text', text: '\n' }] : [node];
    if (node.type === 'text') {
      if (typeof node.text !== 'string' || node.text === '') return [];
      const kept = plain ? [] : cleanMarks(node.marks);
      return [{ type: 'text', text: node.text, ...(kept.length > 0 && { marks: kept }) }];
    }
    return Array.isArray(node.content) ? textParts(node.content, plain) : [];
  });
}

/** Every part that can stand by itself. Text that lies between them gets a paragraph. */
function blocks(nodes: DocNode[], depth: number): DocNode[] {
  const all: DocNode[] = [];
  let loose: DocNode[] = [];
  const end = () => {
    const text = textIn(loose, false);
    if (text.length > 0) all.push(paragraph(text));
    loose = [];
  };
  for (const node of nodes) {
    if (typeof node !== 'object' || node === null) continue;
    if (isInline(node)) {
      loose.push(node);
      continue;
    }
    end();
    all.push(...block(node, depth));
  }
  end();
  return all;
}

function block(node: DocNode, depth: number): DocNode[] {
  const { type } = node;
  const content = Array.isArray(node.content) ? node.content : [];
  if (depth > mostDepth) return [paragraph(textIn(content, false))];
  const attrs = attrsOf(node);
  const made = (inside?: DocNode[]): DocNode => ({
    type,
    ...(attrs && { attrs }),
    ...(inside && inside.length > 0 && { content: inside }),
  });
  if (alone.includes(type)) {
    return type === 'picture' && !/^[\w-]{1,60}$/.test(String(node.attrs?.['id'])) ? [] : [made()];
  }
  if (withText.includes(type)) return [made(textIn(content, type === 'codeBlock'))];
  if (type === 'blockquote') {
    const inside = blocks(content, depth + 1);
    return inside.length > 0 ? [made(inside)] : [];
  }
  if (type === numbers) {
    const [table] = blocks(content, depth + 1).filter((one) => one.type === 'table');
    return [made(table && [table])];
  }
  const parts = holds[type];
  // What is not known is left out, but not what is in it.
  if (!parts) return blocks(content, depth + 1);
  const inside = content
    .filter((one) => parts.includes(one?.type))
    .flatMap((one): DocNode[] => {
      if (one.type === 'tableRow') return block(one, depth + 1);
      const held = blocks(one.content ?? [], depth + 1);
      // A list item starts with text, and no cell is without a place to write.
      if (held.length === 0 || (one.type === 'listItem' && held[0]!.type !== 'paragraph')) {
        held.unshift(paragraph());
      }
      const look = attrsOf(one);
      return [{ type: one.type, ...(look && { attrs: look }), content: held }];
    });
  if (type === 'table' && inside.length > 0) {
    // Each row has as many cells as the longest one.
    const wide = Math.max(...inside.map((row) => row.content!.length));
    for (const row of inside) {
      while (row.content!.length < wide) {
        row.content!.push({ type: row.content!.at(-1)!.type, content: [paragraph()] });
      }
    }
  }
  return inside.length > 0 ? [made(inside)] : [];
}

/** A document with only what the editor and both files know, whoever it came from. */
export function cleaned(given: unknown): DocNode {
  const { content } = (typeof given === 'object' && given !== null ? given : {}) as DocNode;
  const all = blocks(Array.isArray(content) ? content : [], 1);
  return { type: 'doc', content: all.length > 0 ? all : [paragraph()] };
}

/** What a chart in a document shows. */
export const chartIn = ({ attrs }: DocNode) => attrs!['chart'] as unknown as SlideChart;

/** The words in a part, on one line for each paragraph. */
export function wordsIn(node: DocNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'diagram') return `${diagramWords(String(node.attrs!['text']))}\n`;
  if (node.type === 'chart') {
    const { labels, series } = chartIn(node);
    return `${[...series.map(({ name }) => name), ...labels].filter(Boolean).join('  ')}\n`;
  }
  const inside = (node.content ?? []).map(wordsIn);
  if (node.type === 'tableRow') return `${inside.map((cell) => cell.trim()).join('  ')}\n`;
  return withBlocks.includes(node.type) || node.type in holds || node.type === numbers
    ? inside.join('')
    : `${inside.join('')}\n`;
}

/** The ids of the pictures in it. */
export function picturesIn(node: DocNode): string[] {
  if (node.type === 'picture') return [String(node.attrs!['id'])];
  return (node.content ?? []).flatMap(picturesIn);
}
