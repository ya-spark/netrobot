import type { Json } from '@netro-runtime/contracts';
import type { DocNode } from '@netrobot/api';
import { marked, type Token, type Tokens } from 'marked';
import { decoded } from '../documents/extract.js';
import { chartIn, cleaned, paragraph, safeLink, wordsIn } from './content.js';

type Marks = NonNullable<DocNode['marks']>;

/** How agents write a page break, on a line of its own. */
const pageBreak = '\\newpage';
const picture = 'picture:';
/** Cells of a sheet: its id or name, and the id of the part or cells such as "Prices!B2:C5". */
const numbers = 'numbers:';

const safely = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

function inline(tokens: Token[], marks: Marks = []): DocNode[] {
  const text = (value: string): DocNode[] =>
    value === '' ? [] : [{ type: 'text', text: value, ...(marks.length > 0 && { marks }) }];
  return tokens.flatMap((token): DocNode[] => {
    const inside = 'tokens' in token && token.tokens ? token.tokens : undefined;
    const within = (mark: Marks[number]) => inline(inside ?? [], [...marks, mark]);
    switch (token.type) {
      case 'strong':
        return within({ type: 'bold' });
      case 'em':
        return within({ type: 'italic' });
      case 'del':
        return within({ type: 'strike' });
      case 'codespan':
        return [
          {
            type: 'text',
            text: (token as Tokens.Codespan).text,
            marks: [...marks, { type: 'code' }],
          },
        ];
      case 'link': {
        const href = safeLink((token as Tokens.Link).href);
        return href ? within({ type: 'link', attrs: { href } }) : inline(inside ?? [], marks);
      }
      case 'image': {
        const { href, text: alt } = token as Tokens.Image;
        if (href.startsWith(numbers)) {
          const [sheet = '', ...part] = decoded(safely(href.slice(numbers.length))).split('/');
          return [{ type: 'numbers', attrs: { sheet, part: part.join('/'), name: '' } }];
        }
        // One from a website is left out, as loading it could tell the website something.
        return href.startsWith(picture)
          ? [{ type: 'picture', attrs: { id: href.slice(picture.length), alt } }]
          : text(alt);
      }
      case 'br':
        return [{ type: 'hardBreak' }];
      case 'escape':
        return text((token as Tokens.Escape).text);
      case 'checkbox':
        return text((token as { checked?: boolean }).checked ? '☑ ' : '☐ ');
      default:
        if (inside) return inline(inside, marks);
        // A line end in a paragraph is only a space.
        return 'text' in token ? text(decoded(String(token.text)).replace(/ *\n */g, ' ')) : [];
    }
  });
}

/** A picture stands by itself, so it splits the text around it. */
function paragraphs(parts: DocNode[]): DocNode[] {
  const all: DocNode[] = [];
  let line: DocNode[] = [];
  const end = () => {
    // The line ends around a picture are not part of the text.
    while (line.at(-1)?.type === 'hardBreak') line.pop();
    while (line[0]?.type === 'hardBreak') line.shift();
    if (line.length > 0) all.push(paragraph(line));
    line = [];
  };
  for (const part of parts) {
    if (part.type !== 'picture' && part.type !== 'numbers') line.push(part);
    else {
      end();
      all.push(part);
    }
  }
  end();
  return all;
}

function blocks(tokens: Token[]): DocNode[] {
  return tokens.flatMap((token): DocNode[] => {
    switch (token.type) {
      case 'heading': {
        const { depth, tokens } = token as Tokens.Heading;
        return [{ type: 'heading', attrs: { level: Math.min(depth, 4) }, content: inline(tokens) }];
      }
      case 'paragraph':
      case 'text': {
        const { text, tokens } = token as Tokens.Paragraph;
        if (text.trim() === pageBreak) return [{ type: 'pageBreak' }];
        return paragraphs(tokens ? inline(tokens) : inline([token]));
      }
      case 'list': {
        const { ordered, start, items } = token as Tokens.List;
        const content = items.map((item): DocNode => ({
          type: 'listItem',
          content: joined(item.tokens),
        }));
        return [
          ordered
            ? { type: 'orderedList', attrs: { start: Number(start) || 1 }, content }
            : { type: 'bulletList', content },
        ];
      }
      case 'blockquote':
        return [{ type: 'blockquote', content: blocks((token as Tokens.Blockquote).tokens) }];
      case 'code': {
        const { text, lang } = token as Tokens.Code;
        if (lang === 'mermaid') return [{ type: 'diagram', attrs: { text } }];
        const chart = lang === 'chart' ? chartNode(text) : undefined;
        if (chart) return [chart];
        const content = text === '' ? [] : [{ type: 'text', text }];
        return [{ type: 'codeBlock', attrs: { language: lang || null }, content }];
      }
      case 'table': {
        const { header, rows } = token as Tokens.Table;
        const row = (cells: Tokens.TableCell[], type: string): DocNode => ({
          type: 'tableRow',
          content: cells.map((cell) => ({ type, content: paragraphs(cellText(cell)) })),
        });
        return [
          {
            type: 'table',
            content: [row(header, 'tableHeader'), ...rows.map((cells) => row(cells, 'tableCell'))],
          },
        ];
      }
      case 'hr':
        return [{ type: 'horizontalRule' }];
      case 'html':
        return [paragraph([{ type: 'text', text: (token as Tokens.HTML).text.trim() }])];
      default:
        return [];
    }
  });
}

/** A chart as agents write it. One that can not be read stays the text that it is. */
function chartNode(text: string): DocNode | undefined {
  try {
    const { numbers, ...chart } = JSON.parse(text) as Record<string, Json>;
    const given = (typeof numbers === 'object' && numbers !== null ? numbers : {}) as Record<
      string,
      Json
    >;
    const { sheet = '', name = '', cells = '', part = cells } = given;
    return { type: 'chart', attrs: { chart, sheet, part, name } };
  } catch {
    return undefined;
  }
}

/** A task in a list has its box beside the text and not in it. */
function joined(tokens: Token[]): DocNode[] {
  const [first, ...rest] = tokens;
  if (first?.type !== 'checkbox') return blocks(tokens);
  const [text, ...others] = blocks(rest);
  const box = inline([first]);
  return text?.type === 'paragraph'
    ? [paragraph([...box, ...(text.content ?? [])]), ...others]
    : [paragraph(box), ...(text ? [text] : []), ...others];
}

/** In a cell, "<br>" is the only way to begin a new line. */
const cellText = ({ tokens }: Tokens.TableCell) =>
  tokens.flatMap((token) =>
    token.type === 'html' && /^<br ?\/?>$/i.test(token.raw)
      ? [{ type: 'hardBreak' }]
      : inline([token]),
  );

export const fromMarkdown = (text: string): DocNode =>
  cleaned({ type: 'doc', content: blocks(marked.lexer(text)) });

const escaped = (text: string) =>
  text
    .replace(/[\\*`[\]]/g, '\\$&')
    .replace(/(^|[^\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, (found) => found.replace('_', '\\_'))
    .replace(/~/g, '\\~')
    .replace(/<(?=[a-z/!?])/gi, '\\<')
    .replace(/&(?=#?\w+;)/g, '\\&');

/** What would make a line something else than text. */
const atStart = (line: string) =>
  line.replace(/^(\s*)([#>+-]|=+$)/, '$1\\$2').replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2');

const signs: Record<string, string> = { bold: '**', italic: '*', strike: '~~' };

/** Text with its marks. Spaces at the edge of a mark go outside of it, or it would not count. */
function run(nodes: DocNode[], depth = 0): string {
  let out = '';
  for (let at = 0; at < nodes.length;) {
    const node = nodes[at]!;
    if (node.type === 'hardBreak') {
      out += '\\\n';
      at++;
      continue;
    }
    const mark = node.marks?.[depth];
    if (!mark) {
      out += escaped(node.text ?? '');
      at++;
      continue;
    }
    if (mark.type === 'code') {
      const text = (node.text ?? '').replace(/\n/g, ' ');
      const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(({ length }) => length));
      const fence = '`'.repeat(longest + 1);
      const gap = /^`|`$/.test(text) ? ' ' : '';
      out += `${fence}${gap}${text}${gap}${fence}`;
      at++;
      continue;
    }
    let to = at + 1;
    const same = JSON.stringify(mark);
    while (to < nodes.length && JSON.stringify(nodes[to]!.marks?.[depth]) === same) to++;
    const inside = run(nodes.slice(at, to), depth + 1);
    const [, before, text, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inside)!;
    if (text === '') out += inside;
    else if (mark.type === 'link') {
      const href = String(mark.attrs!['href']).replace(/[()\s\\]/g, encodeURIComponent);
      out += `${before}[${text}](${href.replaceAll('(', '%28').replaceAll(')', '%29')})${after}`;
    } else out += `${before}${signs[mark.type]}${text}${signs[mark.type]}${after}`;
    at = to;
  }
  return out;
}

const lines = (nodes: DocNode[] = []) => run(nodes).split('\n').map(atStart).join('\n');
const indent = (text: string, by: string) => text.replace(/\n(?=[^\n])/g, `\n${by}`);

/** Between lines that begin and end it, which nothing in it can be taken for. */
function fenced(language: string, text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(({ length }) => length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

/** One part of a document, as agents read and write it. */
export function blockText(node: DocNode): string {
  const { type, attrs = {}, content = [] } = node;
  switch (type) {
    case 'heading':
      return `${'#'.repeat(Number(attrs['level']))} ${run(content).replaceAll('\\\n', ' ')}`;
    case 'bulletList':
    case 'orderedList': {
      const first = Number(attrs['start'] ?? 1);
      return content
        .map((item, at) => {
          const sign = type === 'bulletList' ? '- ' : `${first + at}. `;
          return sign + indent(blocksText(item.content ?? [], '\n'), ' '.repeat(sign.length));
        })
        .join('\n');
    }
    case 'blockquote':
      return blocksText(content).replace(/^/gm, '> ').replace(/^> $/gm, '>');
    case 'codeBlock': {
      const text = content.map(({ text = '' }) => text).join('');
      return fenced(typeof attrs['language'] === 'string' ? attrs['language'] : '', text);
    }
    case 'table': {
      const rows = content.map(({ content: cells = [] }) =>
        cells.map((cell) =>
          (cell.content ?? [])
            .map((one) =>
              one.content?.[0]?.type === 'text' || !one.content ? lineOf(one) : wordsOf(one),
            )
            .join('<br>')
            .replaceAll('|', '\\|'),
        ),
      );
      const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
      const [head = [], ...rest] = rows;
      return [row(head), row(head.map(() => '---')), ...rest.map(row)].join('\n');
    }
    case 'picture':
      return `![${escaped(String(attrs['alt'] ?? ''))}](${picture}${String(attrs['id'])})`;
    case 'diagram':
      return fenced('mermaid', String(attrs['text']));
    case 'chart': {
      const { type, labels, series } = chartIn(node);
      const { sheet, part, name } = attrs as Record<string, string>;
      const all = {
        type,
        ...(sheet && { numbers: { sheet, part, name } }),
        ...{ labels, series },
      };
      const inside = Object.entries(all).map(([key, value]) => `"${key}":${JSON.stringify(value)}`);
      return fenced('chart', `{${inside.join(',\n')}}`);
    }
    case 'numbers': {
      const cells = (content[0]?.content ?? []).map((row) =>
        (row.content ?? []).map((cell) => wordsIn(cell).trim()).join(' | '),
      );
      const shows = `${String(attrs['name'])} shows now: ${cells.join(' / ')}`;
      const text = escaped(shows.replace(/\s+/g, ' ').slice(0, 3000));
      const to = [attrs['sheet'], attrs['part']].map((one) => encodeURIComponent(String(one)));
      return `![${text}](${numbers}${to.join('/')})`;
    }
    case 'pageBreak':
      return pageBreak;
    case 'horizontalRule':
      return '---';
    default:
      return lines(content);
  }
}

const lineOf = (node: DocNode) =>
  node.type === 'picture' ? blockText(node) : run(node.content ?? []).replaceAll('\\\n', '<br>');
const wordsOf = (node: DocNode): string =>
  (node.content ?? [])
    .map((one) => (one.type === 'text' ? escaped(one.text ?? '') : wordsOf(one)))
    .join(' ');

/** A list right after a paragraph in an item needs no empty line between them. */
function blocksText(nodes: DocNode[], tight?: string): string {
  return nodes.map(blockText).reduce((all, text, at) => {
    if (at === 0) return text;
    const isList = nodes[at]!.type.endsWith('List');
    return `${all}${tight && isList ? tight : '\n\n'}${text}`;
  }, '');
}

export const toMarkdown = ({ content = [] }: DocNode): string => blocksText(content);

/** Letters that models write in a simpler way than people and Word do. Each stays one letter. */
const simple = (text: string) =>
  text
    .replace(/\u00a0/g, ' ')
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");

/**
 * Replaces a passage of the text with another. Only the parts it lies in are read again, so that
 * the rest stays just as it was.
 */
export function replaced(doc: DocNode, old: string, text: string): DocNode | 'missing' | 'twice' {
  const parts = doc.content ?? [];
  const texts = parts.map(blockText);
  const all = texts.join('\n\n');
  const [wanted, searched] = [simple(old.trim()), simple(all)];
  const at = wanted === '' ? -1 : searched.indexOf(wanted);
  if (at === -1) return 'missing';
  if (searched.indexOf(wanted, at + 1) !== -1) return 'twice';
  const end = at + wanted.length;
  let [from, to, start, stop] = [0, 0, 0, 0];
  for (let n = 0, place = 0; n < texts.length; n++) {
    const next = place + texts[n]!.length;
    if (place <= at) [from, start] = [n, place];
    if (place < end) [to, stop] = [n + 1, next];
    place = next + 2;
  }
  const part = all.slice(start, at) + text.trim() + all.slice(end, stop);
  const fresh = part.trim() === '' ? [] : fromMarkdown(part).content!;
  return cleaned({
    type: 'doc',
    content: [...parts.slice(0, from), ...fresh, ...parts.slice(to)],
  });
}
