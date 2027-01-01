/**
 * Diagrams as text, in the part of Mermaid that is needed for flows, architectures, team charts and
 * timelines. Models and many people know it. Colours are those of the document, so lines that only
 * set how something looks are passed over.
 */

export type DiagramShape =
  'box' | 'round' | 'pill' | 'store' | 'circle' | 'question' | 'step' | 'part';

export interface DiagramNode {
  id: string;
  /** Lines are split by a line end. */
  text: string;
  shape: DiagramShape;
  group?: string;
}
export interface DiagramLine {
  from: string;
  to: string;
  text: string;
  look: 'plain' | 'dotted' | 'thick';
  /** At its beginning and at its end. */
  arrows: [boolean, boolean];
}
export interface DiagramGroup {
  id: string;
  text: string;
  group?: string;
}
export interface Flow {
  kind: 'flow';
  direction: 'down' | 'up' | 'right' | 'left';
  nodes: DiagramNode[];
  lines: DiagramLine[];
  groups: DiagramGroup[];
}
export interface Timeline {
  kind: 'timeline';
  title: string;
  times: { part: string; when: string; events: string[] }[];
}
export type Diagram = Flow | Timeline;

/** What is wrong, and in which line, counted from 1. */
export interface DiagramMistake {
  line: number;
  message: string;
}

export const mostDiagramText = 20_000;
const mostNodes = 150;
const mostLines = 300;
const mostWords = 300;

class Mistake extends Error {}

const directions: Record<string, Flow['direction']> = {
  TD: 'down',
  TB: 'down',
  BT: 'up',
  LR: 'right',
  RL: 'left',
};

/** The longest beginnings come first. */
const shapes: [open: string, close: string, shape: DiagramShape][] = [
  ['([', '])', 'pill'],
  ['[(', ')]', 'store'],
  ['((', '))', 'circle'],
  ['[[', ']]', 'part'],
  ['{{', '}}', 'step'],
  ['[', ']', 'box'],
  ['(', ')', 'round'],
  ['{', '}', 'question'],
];

const named: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', nbsp: ' ' };

/** Words as they are shown: without quotes, and with their line ends. */
const shownWords = (given: string) =>
  given
    .trim()
    .replace(/^"/, '')
    .replace(/"$/, '')
    .replace(/<br ?\/?>|\\n/gi, '\n')
    .replace(/[&#](quot|amp|lt|gt|nbsp);/g, (_, name: string) => named[name]!)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .trim()
    .slice(0, mostWords);

/** Goes through one line, from left to right. */
class Reader {
  at = 0;
  constructor(readonly line: string) {}

  get isDone() {
    this.skip();
    return this.at >= this.line.length;
  }
  skip() {
    while (this.line[this.at] === ' ' || this.line[this.at] === '\t') this.at++;
  }
  /** What is here, if it fits. The pattern needs the sign "y". */
  take(pattern: RegExp): RegExpExecArray | undefined {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.line);
    if (!found) return undefined;
    this.at += found[0].length;
    return found;
  }
  takes(text: string): boolean {
    if (!this.line.startsWith(text, this.at)) return false;
    this.at += text.length;
    return true;
  }
  /** Everything before this, and goes on after it. What is in quotes does not end it. */
  until(close: string): string | undefined {
    let from = this.at;
    while (this.line[from] === ' ') from++;
    if (this.line[from] === '"') {
      const quote = this.line.indexOf('"', from + 1);
      if (quote !== -1) from = quote + 1;
    }
    const end = this.line.indexOf(close, from);
    if (end === -1) return undefined;
    const text = this.line.slice(this.at, end);
    this.at = end + close.length;
    return text;
  }
  get rest() {
    const text = this.line.slice(this.at).trim();
    return text.length > 30 ? `${text.slice(0, 30)}…` : text;
  }
}

const idHere = /[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/uy;
const classHere = /:::[\w-]+/y;
/** A whole line between two boxes: -->, ---, -.->, ==>, <-->, --x and --o. */
const wholeLine = /(<|[xo](?=[-=]))?(-{2,}|-\.{1,9}-|={2,})([>xo](?![\p{L}\p{N}_])|>)?/uy;
/** The first half of one with words in it, such as "-- yes -->". */
const halfLine = /(<)?(--|-\.|==)(?=[ \t"\p{L}\p{N}])/uy;
const ends: Record<string, RegExp> = {
  '--': /-{2,}(>)?/g,
  '-.': /\.{1,9}-(>)?/g,
  '==': /={2,}(>)?/g,
};

function flowFrom(lines: { text: string; line: number }[], direction: Flow['direction']): Flow {
  const nodes = new Map<string, DiagramNode>();
  const groups: DiagramGroup[] = [];
  const all: DiagramLine[] = [];
  const open: string[] = [];

  const nodeFrom = (reader: Reader): string => {
    reader.skip();
    const id = reader.take(idHere)?.[0];
    if (!id) {
      throw new Mistake(
        reader.isDone
          ? 'A line needs a box at both of its ends.'
          : `"${reader.rest}" can not be read. A box is a short name and then its words, such as A[First step].`,
      );
    }
    const found = shapes.find(([begin]) => reader.takes(begin));
    let text: string | undefined;
    if (found) {
      text = reader.until(found[1]);
      if (text === undefined)
        throw new Mistake(`"${found[1]}" is missing after "${id}${found[0]}".`);
    }
    reader.take(classHere);
    const group = open.at(-1);
    const before = nodes.get(id);
    if (!before && groups.some((one) => one.id === id)) return id;
    nodes.set(id, {
      ...{ id, text: before?.text ?? id, shape: before?.shape ?? 'box' },
      ...(found && { text: shownWords(text!) || id, shape: found[2] }),
      ...((before?.group ?? group) !== undefined && { group: before?.group ?? group! }),
    });
    if (nodes.size > mostNodes) throw new Mistake(`At most ${mostNodes} boxes can be drawn.`);
    return id;
  };
  const nodesFrom = (reader: Reader): string[] => {
    const ids = [nodeFrom(reader)];
    for (reader.skip(); reader.takes('&'); reader.skip()) ids.push(nodeFrom(reader));
    return ids;
  };
  const lineFrom = (reader: Reader): Omit<DiagramLine, 'from' | 'to'> => {
    reader.skip();
    const start = reader.at;
    const lookOf = (sign: string) =>
      sign.startsWith('=') ? 'thick' : sign.startsWith('-.') ? 'dotted' : 'plain';
    const whole = reader.take(wholeLine);
    // "-- yes -->" begins like a line without an end.
    const isHalf = whole?.[2] === '--' && !whole[3];
    if (whole && !isHalf && !(whole[2] === '==' && !whole[3])) {
      reader.skip();
      let text = '';
      if (reader.takes('|')) {
        const words = reader.until('|');
        if (words === undefined) throw new Mistake('The second "|" after the words is missing.');
        text = shownWords(words);
      }
      return { text, look: lookOf(whole[2]!), arrows: [!!whole[1], !!whole[3]] };
    }
    reader.at = start;
    const half = reader.take(halfLine);
    if (half) {
      const end = ends[half[2]!]!;
      end.lastIndex = reader.at;
      const found = end.exec(reader.line);
      if (found) {
        const text = shownWords(reader.line.slice(reader.at, found.index));
        reader.at = found.index + found[0].length;
        return { text, look: lookOf(half[2]!), arrows: [!!half[1], !!found[1]] };
      }
    }
    reader.at = start;
    throw new Mistake(`"${reader.rest}" can not be read. A line between two boxes is -->.`);
  };

  for (const { text, line } of lines) {
    const reader = new Reader(text);
    try {
      if (/^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr)\b/.test(text)) {
        continue;
      }
      if (/^subgraph\b/.test(text)) {
        reader.at = 'subgraph'.length;
        reader.skip();
        const start = reader.at;
        const id = reader.take(idHere)?.[0];
        reader.skip();
        let words: string | undefined;
        if (id && reader.takes('[')) {
          words = reader.until(']');
          if (words === undefined) throw new Mistake('"]" is missing after the name of the group.');
        } else words = text.slice(start);
        const group = open.at(-1);
        const own = id !== undefined && (reader.isDone || words !== text.slice(start)) ? id : words;
        const name = own || `group ${groups.length + 1}`;
        if (groups.some((one) => one.id === name)) {
          throw new Mistake(`There are two groups called "${name}".`);
        }
        nodes.delete(name);
        groups.push({ id: name, text: shownWords(words), ...(group !== undefined && { group }) });
        open.push(name);
        continue;
      }
      if (text === 'end') {
        if (open.pop() === undefined) throw new Mistake('There is no group that ends here.');
        continue;
      }
      let from = nodesFrom(reader);
      while (!reader.isDone) {
        const look = lineFrom(reader);
        const to = nodesFrom(reader);
        for (const one of from) for (const other of to) all.push({ from: one, to: other, ...look });
        if (all.length > mostLines) throw new Mistake(`At most ${mostLines} lines can be drawn.`);
        from = to;
      }
    } catch (error) {
      throw Object.assign(error as Error, { line });
    }
  }
  if (open.length > 0) {
    throw Object.assign(new Mistake('A group is not closed. Write "end" on a line after it.'), {
      line: lines.at(-1)!.line,
    });
  }
  return { kind: 'flow', direction, nodes: [...nodes.values()], lines: all, groups };
}

function timelineFrom(lines: { text: string; line: number }[]): Timeline {
  const made: Timeline = { kind: 'timeline', title: '', times: [] };
  let part = '';
  for (const { text, line } of lines) {
    if (/^title\s/.test(text)) made.title = shownWords(text.slice(6));
    else if (/^section\s/.test(text)) part = shownWords(text.slice(8));
    else if (!/^acc(Title|Descr)\b/.test(text)) {
      // "10:30" is a time, and not two parts.
      const [when = '', ...events] = text.split(/:(?!\d\d(?!\d))/).map(shownWords);
      const some = events.filter(Boolean);
      const last = made.times.at(-1);
      if (when) made.times.push({ part, when, events: some });
      else if (last) last.events.push(...some);
      else {
        throw Object.assign(new Mistake('Write a time first, such as "March : Start".'), { line });
      }
    }
    if (made.times.length > 60) {
      throw Object.assign(new Mistake('At most 60 times can be drawn.'), { line });
    }
  }
  return made;
}

/** The lines without notes, each with its number. In a flow, ";" ends one too. */
const linesIn = (text: string) =>
  text
    .slice(0, mostDiagramText)
    .split('\n')
    .map((one, at) => ({ text: one.trim(), line: at + 1 }))
    .filter(({ text }) => text !== '' && !text.startsWith('%%'));

const withoutEnd = ({ text, line }: { text: string; line: number }) => ({
  line,
  text: text.replace(/;$/, '').trimEnd(),
});

/** Reads the text of a diagram, or says where it can not be read. */
export function diagramFrom(text: string): Diagram | DiagramMistake {
  const [first, ...rest] = linesIn(text);
  if (!first) return { line: 1, message: 'There is nothing to draw yet.' };
  const [word = '', way = ''] = first.text.replace(/;$/, '').split(/\s+/);
  try {
    let made: Diagram;
    if (word === 'timeline') made = timelineFrom(rest);
    else if (word === 'flowchart' || word === 'graph') {
      const direction = directions[(way || 'TD').toUpperCase()];
      if (!direction) {
        return { line: first.line, message: `"${way}" is not a direction. Use TD or LR.` };
      }
      made = flowFrom(rest.map(withoutEnd), direction);
    } else {
      return {
        line: first.line,
        message: 'Begin with "flowchart TD", "flowchart LR" or "timeline". Others are not drawn.',
      };
    }
    const count = made.kind === 'flow' ? made.nodes.length : made.times.length;
    return count > 0 ? made : { line: first.line, message: 'There is nothing to draw yet.' };
  } catch (error) {
    if (!(error instanceof Mistake)) throw error;
    const { line } = error as Mistake & { line?: number };
    return { line: line ?? first.line, message: error.message };
  }
}

export const isMistake = (one: Diagram | DiagramMistake): one is DiagramMistake => 'message' in one;

/** Every word in it, for the search and for people who do not see it. */
export function diagramWords(text: string): string {
  const made = diagramFrom(text);
  if (isMistake(made)) return text;
  const all =
    made.kind === 'flow'
      ? [
          ...made.groups.map((one) => one.text),
          ...made.nodes.map((one) => one.text),
          ...made.lines.map((one) => one.text),
        ]
      : [made.title, ...made.times.flatMap(({ part, when, events }) => [part, when, ...events])];
  return [...new Set(all.map((one) => one.replaceAll('\n', ' ')).filter(Boolean))].join('\n');
}

/** Without the lines that are only for who writes it. */
export const withoutNotes = (text: string) =>
  text
    .split('\n')
    .filter((line) => !line.trim().startsWith('%%'))
    .join('\n');

/** What people begin with. */
export const diagramStarts = {
  flow: `flowchart LR
  A([Request]) --> B{Complete?}
  B -->|Yes| C[Review]
  B -->|No| D[Ask for more]
  D --> A
  C --> E([Done])`,
  architecture: `flowchart LR
  user([Customer]) --> web
  subgraph cloud [Cloud]
    web[Website] --> api[Service]
    api --> data[(Database)]
  end
  api -.-> mail[Email]`,
  timeline: `timeline
  title The project
  March : Start : First plan
  April : Design
  June : Build : Test
  August : Go live`,
  team: `flowchart TD
  lead[Name<br>Lead] --> one[Name<br>Design]
  lead --> two[Name<br>Build]
  lead --> three[Name<br>Support]`,
};
export type DiagramStart = keyof typeof diagramStarts;
