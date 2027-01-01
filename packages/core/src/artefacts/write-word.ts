import { contrast, diagramWords, type DocNode } from '@netrobot/api';
import * as docx from 'docx';
import { brandOf } from './brand.js';
import { chartIn, paragraph } from './content.js';
import { drawingId } from './drawings.js';
import { type Picture, pictureSize } from './pictures.js';

/** The width of the text on an A4 page, in pixels and in the units of Word. */
const pageWidth = { pixels: 600, twips: 9026 };
const mostHeight = 850;
const step = 720;

const headings = [
  docx.HeadingLevel.HEADING_1,
  docx.HeadingLevel.HEADING_2,
  docx.HeadingLevel.HEADING_3,
  docx.HeadingLevel.HEADING_4,
];
const border = { style: docx.BorderStyle.SINGLE, size: 4, color: 'BFC5CC' };
const borders = { top: border, bottom: border, left: border, right: border };

const wordTypes: Record<string, 'png' | 'gif'> = { 'image/png': 'png', 'image/gif': 'gif' };

/** Characters that XML cannot hold would make a file that Word does not open. */
// eslint-disable-next-line no-control-regex
const clean = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');

type Around = Partial<
  Pick<docx.IParagraphOptions, 'indent' | 'border' | 'numbering' | 'alignment'>
>;

const logoOf = (logo: Picture) => {
  const { width, height } = pictureSize(logo);
  const scale = Math.min(200 / width, 44 / height);
  return new docx.ImageRun({
    ...{ type: wordTypes[logo.type] ?? 'jpg', data: logo.bytes },
    transformation: {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    },
  });
};

/** Pictures of charts and diagrams have so many dots for each one that they are shown with. */
const drawnSharper = 3;

/** A chart as a table, and a diagram as its text, where no picture could be made. */
function plainly(node: DocNode): DocNode {
  if (node.type === 'diagram') {
    return { type: 'codeBlock', content: [{ type: 'text', text: String(node.attrs!['text']) }] };
  }
  const { labels, series } = chartIn(node);
  const row = (type: string, cells: string[]): DocNode => ({
    type: 'tableRow',
    content: cells.map((text) => ({
      type,
      content: [paragraph(text === '' ? [] : [{ type: 'text', text }])],
    })),
  });
  return {
    type: 'table',
    content: [
      row('tableHeader', ['', ...series.map(({ name }) => name)]),
      ...labels.map((label, at) =>
        row('tableCell', [label, ...series.map(({ values }) => String(values[at]))]),
      ),
    ],
  };
}

/** Makes a Word file, with the name above and the number below each page. */
export async function writeWord(
  name: string,
  doc: DocNode,
  pictures: Map<string, Picture>,
): Promise<Uint8Array> {
  const lists: { reference: string; levels: docx.ILevelsOptions[] }[] = [];
  /** Each list counts by itself, so each has its own. */
  const list = (ordered: boolean, start: number) => {
    const reference = `list-${lists.length}`;
    const levels = Array.from({ length: 9 }, (_, level) => ({
      level,
      start: ordered ? start : 1,
      format: ordered ? docx.LevelFormat.DECIMAL : docx.LevelFormat.BULLET,
      text: ordered ? `%${level + 1}.` : ['•', '◦', '▪'][level % 3]!,
      alignment: docx.AlignmentType.LEFT,
      style: { paragraph: { indent: { left: step * (level + 1), hanging: 360 } } },
    }));
    lists.push({ reference, levels });
    return reference;
  };

  /** How wide a picture can be, which is less in a table. */
  let room = pageWidth.pixels;

  const run = (node: DocNode, isLink = false) => {
    if (node.type === 'hardBreak') return new docx.TextRun({ break: 1 });
    const has = (type: string) => node.marks?.some((mark) => mark.type === type) === true;
    return new docx.TextRun({
      text: clean(node.text ?? ''),
      ...(has('bold') && { bold: true }),
      ...(has('italic') && { italics: true }),
      ...(has('strike') && { strike: true }),
      ...(has('code') && { font: 'Consolas' }),
      ...(isLink && { style: 'Hyperlink' }),
    });
  };
  const runs = (nodes: DocNode[] = []) =>
    nodes.map((node) => {
      const href = node.marks?.find(({ type }) => type === 'link')?.attrs?.['href'];
      return typeof href === 'string'
        ? new docx.ExternalHyperlink({ link: clean(href), children: [run(node, true)] })
        : run(node);
    });

  const blocks = (
    nodes: DocNode[] = [],
    around: Around = {},
    level = 0,
  ): (docx.Paragraph | docx.Table)[] =>
    nodes.flatMap((node): (docx.Paragraph | docx.Table)[] => {
      const { type, attrs = {}, content = [] } = node;
      switch (type) {
        case 'heading':
          return [
            new docx.Paragraph({
              ...around,
              heading: headings[Number(attrs['level']) - 1]!,
              children: runs(content),
            }),
          ];
        case 'bulletList':
        case 'orderedList': {
          const reference = list(type === 'orderedList', Number(attrs['start'] ?? 1));
          const at = Math.min(level, 8);
          const indent = { left: step * (at + 1) };
          return content.flatMap(({ content: [first, ...rest] = [] }) => [
            ...blocks(first ? [first] : [], { numbering: { reference, level: at } }, level + 1),
            ...blocks(rest, { indent }, level + 1),
          ]);
        }
        case 'blockquote':
          return blocks(
            content,
            {
              indent: { left: 360 + step * level },
              border: {
                left: { style: docx.BorderStyle.SINGLE, size: 18, color: 'BFC5CC', space: 12 },
              },
            },
            level,
          );
        case 'codeBlock':
          return content
            .map(({ text = '' }) => text)
            .join('')
            .split('\n')
            .map(
              (line) =>
                new docx.Paragraph({
                  ...around,
                  spacing: { after: 0 },
                  shading: { type: docx.ShadingType.CLEAR, fill: 'F3F4F6' },
                  children: [new docx.TextRun({ text: clean(line), font: 'Consolas', size: 19 })],
                }),
            );
        case 'numbers':
          return blocks(content, around);
        case 'table': {
          const columns = content[0]?.content?.length ?? 1;
          const width = Math.floor(pageWidth.twips / columns);
          const before = room;
          room = Math.max(20, before / columns - 16);
          const made = [
            new docx.Table({
              width: { size: width * columns, type: docx.WidthType.DXA },
              columnWidths: Array.from({ length: columns }, () => width),
              rows: content.map(({ content: cells = [] }) => {
                const isHead = cells.every((cell) => cell.type === 'tableHeader');
                return new docx.TableRow({
                  // Left out where it does not count, as some programs only look if it is there.
                  ...(isHead && { tableHeader: true }),
                  cantSplit: true,
                  children: cells.map(
                    (cell) =>
                      new docx.TableCell({
                        borders,
                        width: { size: width, type: docx.WidthType.DXA },
                        margins: { top: 60, bottom: 60, left: 110, right: 110 },
                        ...(cell.type === 'tableHeader' && {
                          shading: { type: docx.ShadingType.CLEAR, fill: 'EEF1F5' },
                        }),
                        children: cellBlocks(cell),
                      }),
                  ),
                });
              }),
            }),
            // Without this, Word joins it to a table right after it.
            new docx.Paragraph({ spacing: { after: 60 } }),
          ];
          room = before;
          return made;
        }
        case 'chart':
        case 'diagram':
        case 'picture': {
          const text = String(attrs['text']);
          const id =
            type === 'picture'
              ? String(attrs['id'])
              : drawingId(type === 'chart' ? chartIn(node) : text);
          const found = pictures.get(id);
          if (!found) return type === 'picture' ? [] : blocks([plainly(node)], around, level);
          const { width, height } = pictureSize(found);
          const largest = type === 'picture' ? 1 : 1 / drawnSharper;
          const scale = Math.min(largest, room / width, mostHeight / height);
          const alt = clean(
            type === 'picture'
              ? String(attrs['alt'] ?? '')
              : type === 'chart'
                ? chartIn(node).labels.join(', ')
                : diagramWords(text).replaceAll('\n', ', '),
          ).slice(0, 1000);
          return [
            new docx.Paragraph({
              ...around,
              ...(type === 'diagram' && { alignment: docx.AlignmentType.CENTER }),
              children: [
                new docx.ImageRun({
                  type: wordTypes[found.type] ?? 'jpg',
                  data: found.bytes,
                  transformation: {
                    width: Math.max(1, Math.round(width * scale)),
                    height: Math.max(1, Math.round(height * scale)),
                  },
                  ...(alt && { altText: { name: alt, title: alt, description: alt } }),
                }),
              ],
            }),
          ];
        }
        case 'pageBreak':
          return [new docx.Paragraph({ children: [new docx.PageBreak()] })];
        case 'horizontalRule':
          return [new docx.Paragraph({ border: { bottom: { ...border, space: 1 } } })];
        default:
          return [new docx.Paragraph({ ...around, children: runs(content) })];
      }
    });
  /** The words in a cell. Those in its head are bold, and the last thing in a cell is a paragraph. */
  const cellBlocks = (cell: DocNode) => {
    const inside = (cell.content ?? []).map((node) =>
      cell.type === 'tableHeader' && node.type === 'paragraph'
        ? {
            ...node,
            content: (node.content ?? []).map((one) => ({
              ...one,
              marks: [{ type: 'bold' }, ...(one.marks ?? [])],
            })),
          }
        : node,
    );
    const isRight = cell.attrs?.['align'] === 'right';
    const made = blocks(inside, isRight ? { alignment: docx.AlignmentType.RIGHT } : {});
    return made.at(-1) instanceof docx.Paragraph ? made : [...made, new docx.Paragraph({})];
  };

  const children = blocks(doc.content);
  const brand = brandOf('document', doc);
  const hex = (colour: string) => colour.slice(1).toUpperCase();
  const isClear = brand && contrast(brand.accent, '#ffffff') >= 3;
  const headColour = brand ? hex(isClear ? brand.accent : brand.text) : '1F2937';
  const logo = brand?.logo === undefined ? undefined : pictures.get(brand.logo);
  const small = { size: 18, color: '6B7280' };
  const heading = (size: number, before: number) => ({
    run: { size, bold: true, color: headColour, font: brand?.headings ?? 'Calibri' },
    paragraph: { spacing: { before, after: 120 }, keepNext: true },
  });
  const file = new docx.Document({
    title: clean(name),
    creator: 'NetroBot',
    numbering: { config: lists },
    styles: {
      default: {
        document: {
          run: {
            font: brand?.font ?? 'Calibri',
            size: 22,
            ...(brand && { color: hex(brand.text) }),
          },
          paragraph: { spacing: { after: 140, line: 276, lineRule: docx.LineRuleType.AUTO } },
        },
        heading1: heading(36, 360),
        heading2: heading(28, 300),
        heading3: heading(24, 240),
        heading4: heading(22, 200),
      },
    },
    sections: [
      {
        properties: { page: { size: { width: 11906, height: 16838 } } },
        headers: {
          default: new docx.Header({
            children: [
              logo
                ? new docx.Paragraph({ spacing: { after: 240 }, children: [logoOf(logo)] })
                : new docx.Paragraph({
                    children: [new docx.TextRun({ ...small, text: clean(name) })],
                  }),
            ],
          }),
        },
        footers: {
          default: new docx.Footer({
            children: [
              new docx.Paragraph({
                alignment: brand?.footer ? docx.AlignmentType.LEFT : docx.AlignmentType.CENTER,
                ...(brand?.footer && {
                  tabStops: [{ type: docx.TabStopType.RIGHT, position: pageWidth.twips }],
                }),
                children: [
                  ...(brand?.footer
                    ? [new docx.TextRun({ ...small, text: `${clean(brand.footer)}\t` })]
                    : []),
                  new docx.TextRun({ ...small, children: [docx.PageNumber.CURRENT] }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  return new Uint8Array(await docx.Packer.toBuffer(file));
}
