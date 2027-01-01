import {
  type ArtefactContent,
  cellName,
  columnName,
  type Deck,
  diagramFrom,
  type DocNode,
  fontStack,
  isIn,
  isMistake,
  lookOf as coloursOf,
  rangeOf,
  type Sheet,
  type SlideChart,
  type SheetTab,
  shownIn,
  usedRange,
  usualWidth,
} from '@netrobot/api';
import { Fragment, type ReactNode, useContext } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { brandIn, inStyle, lookIn, pageClass, pageStyle, SheetBrand } from './Branded.js';
import { Diagram, diagramSize } from './Diagram.js';
import { PaperChart } from './DrawnParts.js';
import { backOf, ChartView, lookOf, styleOf } from './Grid.js';
import { PicturesFrom, SlideView } from './SlideView.js';
import css from './style.css?inline';

/** Charts and diagrams that the server needs as pictures, each on a page as large as it is. */
export interface DrawJob {
  kind: 'drawings';
  name: string;
  drawings: {
    look: Pick<Deck, 'theme' | 'own' | 'brand'>;
    chart?: SlideChart;
    diagram?: string;
    box?: { w: number; h: number };
  }[];
}

/** What the server gives to have an artefact printed. */
export interface PrintJob {
  kind: 'document' | 'slides' | 'sheet';
  name: string;
  content: ArtefactContent;
  /** The address of each picture, with the picture itself in it. */
  pictures: Map<string, string>;
  paper: 'a4' | 'letter';
  /** Slides only: each on a sheet of paper, with what the speaker says below it. */
  notes: boolean;
}

const marked = (text: ReactNode, { type, attrs }: NonNullable<DocNode['marks']>[number]) => {
  if (type === 'bold') return <strong>{text}</strong>;
  if (type === 'italic') return <em>{text}</em>;
  if (type === 'strike') return <s>{text}</s>;
  if (type === 'code') return <code>{text}</code>;
  return <a href={String(attrs?.['href'])}>{text}</a>;
};

/** A part of a document, as the editor shows it. */
function Part({ node, pictures }: { node: DocNode; pictures: Map<string, string> }): ReactNode {
  const look = lookIn(useContext(SheetBrand));
  const { type, attrs = {}, content = [] } = node;
  const inside = content.map((one, at) => <Part key={at} node={one} pictures={pictures} />);
  switch (type) {
    case 'text':
      return (node.marks ?? []).reduceRight<ReactNode>(marked, node.text);
    case 'hardBreak':
      return <br />;
    case 'paragraph':
      // An empty line is as high as one with words.
      return <p>{inside.length > 0 ? inside : <br />}</p>;
    case 'heading': {
      const Tag = `h${Number(attrs['level'])}` as 'h1';
      return <Tag>{inside}</Tag>;
    }
    case 'bulletList':
      return <ul>{inside}</ul>;
    case 'orderedList':
      return <ol start={Number(attrs['start'] ?? 1)}>{inside}</ol>;
    case 'listItem':
      return <li>{inside}</li>;
    case 'blockquote':
      return <blockquote>{inside}</blockquote>;
    case 'codeBlock':
      return (
        <pre>
          <code>{inside}</code>
        </pre>
      );
    case 'horizontalRule':
      return <hr />;
    case 'pageBreak':
      return <div className="next-page" />;
    case 'picture': {
      const src = pictures.get(String(attrs['id']));
      return src ? <img src={src} alt={String(attrs['alt'] ?? '')} /> : null;
    }
    case 'chart':
      return <PaperChart chart={attrs['chart'] as unknown as SlideChart} look={look} />;
    case 'diagram': {
      const text = String(attrs['text']);
      return isMistake(diagramFrom(text)) ? (
        <pre>
          <code>{text}</code>
        </pre>
      ) : (
        <Diagram text={text} look={look} />
      );
    }
    case 'table':
      return (
        <table>
          <tbody>{inside}</tbody>
        </table>
      );
    case 'tableRow':
      return <tr>{inside}</tr>;
    case 'tableHeader':
      return <th data-align={attrs['align']}>{inside}</th>;
    case 'tableCell':
      return <td data-align={attrs['align']}>{inside}</td>;
    default:
      return <Fragment>{inside}</Fragment>;
  }
}

const sheets = { a4: '210mm 297mm', letter: '8.5in 11in' };

const forDocument = (paper: PrintJob['paper']) => `
@page { size: ${sheets[paper]}; margin: 20mm 20mm 18mm;
  @bottom-center { content: counter(page) ' / ' counter(pages); font: 8pt Inter, sans-serif; color: #5b5f6a; } }
html { font-size: 11pt; }
.paper { min-height: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; }
.paper :is(h1, h2, h3, h4) { break-after: avoid; }
.paper :is(tr, img, pre, blockquote, .paper-chart, .diagram) { break-inside: avoid; }
.paper :is(p, li) { orphans: 2; widows: 2; }
.paper img { max-height: 230mm; object-fit: contain; object-position: left; }
.paper .diagram { max-height: 230mm; }
.next-page { break-after: page; margin: 0; }
.paper::after { display: none !important; }`;

/** A slide as wide as the page, and nothing else on it. */
const forSlides = `
@page { size: 13.333in 7.5in; margin: 0; }
.print-slide { width: 13.333in; height: 7.5in; overflow: hidden; break-after: page; }
.print-slide:last-child { break-after: auto; }
.print-slide .slide { height: 100%; aspect-ratio: auto; }`;

const forNotes = (paper: PrintJob['paper']) => `
@page { size: ${sheets[paper]}; margin: 18mm;
  @bottom-center { content: counter(page) ' / ' counter(pages); font: 8pt Inter, sans-serif; color: #5b5f6a; } }
html { font-size: 11pt; }
.print-slide { break-after: page; }
.print-slide:last-child { break-after: auto; }
.print-slide .slide { border: 1px solid #dfe0e6; }
.print-slide p { margin: 1.2rem 0 0; white-space: pre-wrap; }`;

/** Lying, as most sheets are wider than they are high. */
const forSheet = (paper: PrintJob['paper']) => `
@page { size: ${sheets[paper].split(' ').reverse().join(' ')}; margin: 14mm;
  @bottom-center { content: counter(page) ' / ' counter(pages); font: 8pt Inter, sans-serif; color: #5b5f6a; } }
html { font-size: 9.5pt; }
h2 { margin: 0 0 3mm; font-size: 12pt; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.sheet-logo { display: block; max-width: 50mm; max-height: 14mm; margin: 0 0 5mm; }
:is(table, .charts) + h2 { break-before: page; }
tr { break-inside: avoid; }
td { padding: 1mm 1.6mm; border: 1px solid #dfe0e6; overflow-wrap: anywhere; }
.to-right { text-align: right; } .to-center { text-align: center; }
.bold { font-weight: 650; } .italic { font-style: italic; } .wrong { color: #b3261e; }
.underlined { text-decoration: underline; } .struck { text-decoration: line-through; }
.underlined.struck { text-decoration: underline line-through; }
.charts { display: flex; flex-wrap: wrap; gap: 6mm; margin-top: 8mm; }
.charts > div { break-inside: avoid; }`;

/** One tab, as wide as the page, with its charts below. */
function PrintedTab({ tab, isOnly }: { tab: SheetTab; isOnly: boolean }) {
  const used = usedRange(tab);
  const charts = tab.charts ?? [];
  if (!used && charts.length === 0) return null;
  const merges = (tab.merges ?? []).map((name) => rangeOf(name)!);
  const right = Math.max(used?.right ?? 0, ...(used ? merges.map(({ right }) => right) : []));
  const columns = Array.from({ length: right }, (_, at) => at + 1).filter(
    (column) => tab.widths?.[columnName(column)] !== 0,
  );
  const rows = Array.from({ length: used?.bottom ?? 0 }, (_, at) => at + 1).filter(
    (row) => tab.heights?.[row] !== 0,
  );
  const widths = columns.map((column) => tab.widths?.[columnName(column)] ?? usualWidth);
  const all = widths.reduce((sum, width) => sum + width, 0);
  return (
    <>
      {!isOnly && <h2>{tab.name}</h2>}
      <table>
        <colgroup>
          {columns.map((column, at) => (
            <col key={column} style={{ width: `${(widths[at]! / all) * 100}%` }} />
          ))}
        </colgroup>
        <tbody>
          {rows.map((row) => (
            <tr key={row}>
              {columns.map((column) => {
                const spot = { row, column };
                const merge = merges.find((range) => isIn(spot, range));
                const first = merge && {
                  row: rows.find((one) => one >= merge.top),
                  column: columns.find((one) => one >= merge.left),
                };
                if (first && (first.row !== row || first.column !== column)) return null;
                const cell =
                  tab.cells[cellName(merge ? { row: merge.top, column: merge.left } : spot)];
                const within = (all: number[], from: number, to: number) =>
                  all.filter((one) => one >= from && one <= to).length;
                return (
                  <td
                    key={column}
                    {...(merge && {
                      rowSpan: within(rows, merge.top, merge.bottom),
                      colSpan: within(columns, merge.left, merge.right),
                    })}
                    className={cell && lookOf(cell)}
                    style={{ ...(cell && styleOf(cell)), ...(cell?.look && backOf(cell.look)) }}
                  >
                    {shownIn(cell) || '\u00a0'}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {charts.length > 0 && (
        <div className="charts">
          {charts.map((chart) => (
            <div key={chart.id} style={{ width: chart.width }}>
              <ChartView chart={chart} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function pageOf(name: string, style: string, body: ReactNode): string {
  const page = (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        {/* Nothing in it runs, and nothing is fetched. */}
        <meta
          httpEquiv="Content-Security-Policy"
          content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"
        />
        <title>{name}</title>
        <style dangerouslySetInnerHTML={{ __html: css.replaceAll('</', '<\\/') }} />
        <style
          dangerouslySetInnerHTML={{
            __html: `:root { color-scheme: light; } body { background: #fff; print-color-adjust: exact; }${style}`,
          }}
        />
      </head>
      <body>{body}</body>
    </html>
  );
  return `<!doctype html>${renderToStaticMarkup(page)}`;
}

/** In their own size they would not be sharp on paper. Large ones already are. */
const larger = (width: number) => Math.min(2, 1600 / width);

/** Every drawing on a page of its own, which is just as large. */
function drawingsPage({ name, drawings }: DrawJob): string {
  const all = drawings.map(({ look: deck, chart, diagram = '', box }) => {
    const look = coloursOf(deck);
    const size = box ?? (chart ? { w: 600, h: 300 } : diagramSize(diagram));
    const by = larger(size.w);
    return {
      ...{ look, w: Math.ceil(size.w * by), h: Math.ceil(size.h * by) },
      drawn: chart ? (
        <PaperChart chart={chart} look={look} />
      ) : (
        <Diagram text={diagram} look={look} box={size} />
      ),
    };
  });
  return pageOf(
    name,
    `body { margin: 0; } .print-slide { overflow: hidden; break-after: page; }
.print-slide:last-child { break-after: auto; }
.print-slide .paper-chart { margin: 0; }
${all.map(({ w, h }, at) => `@page d${at} { size: ${w}px ${h}px; margin: 0; } .d${at} { page: d${at}; }`).join('\n')}`,
    all.map(({ look, w, h, drawn }, at) => (
      <div
        key={at}
        className={`print-slide d${at}`}
        style={{
          ...{ width: w, height: h, background: look.back, color: look.text },
          fontFamily: fontStack(look.font),
        }}
      >
        {drawn}
      </div>
    )),
  );
}

/** A page that needs nothing from anywhere, for a browser that makes a PDF or pictures of it. */
export function printPage(job: PrintJob | DrawJob): string {
  if (job.kind === 'drawings') return drawingsPage(job);
  const { kind, name, content, pictures, paper, notes } = job;
  const isDeck = kind === 'slides';
  const deck = content as Deck;
  const brand = brandIn(content);
  const logo = brand?.logo && pictures.get(brand.logo);
  const line =
    brand?.footer && !(isDeck && !notes)
      ? `@page { @bottom-left { content: ${inStyle(brand.footer)}; font: 8pt ${fontStack(brand.font)}; color: #5b5f6a; }
  @bottom-center { content: none; }
  @bottom-right { content: counter(page) ' / ' counter(pages); font: 8pt Inter, sans-serif; color: #5b5f6a; } }`
      : '';
  const style =
    kind === 'sheet'
      ? forSheet(paper)
      : isDeck
        ? notes
          ? forNotes(paper)
          : forSlides
        : forDocument(paper);
  return pageOf(
    name,
    style + line,
    kind === 'sheet' ? (
      <SheetBrand value={brand}>
        {logo && <img className="sheet-logo" src={logo} alt="" />}
        {(content as Sheet).tabs.map((tab, _, { length }) => (
          <PrintedTab key={tab.id} tab={tab} isOnly={length === 1} />
        ))}
      </SheetBrand>
    ) : isDeck ? (
      <PicturesFrom value={(_, id) => pictures.get(id) ?? ''}>
        {deck.slides.map((slide) => (
          <div className="print-slide" key={slide.id}>
            <SlideView artefactId="" deck={deck} slide={slide} />
            {notes && slide.notes.trim() !== '' && <p>{slide.notes}</p>}
          </div>
        ))}
      </PicturesFrom>
    ) : (
      <SheetBrand value={brand}>
        <div className={`paper-holder ${pageClass(brand)}`} style={pageStyle(brand, logo)}>
          <div className="paper">
            {(content as DocNode).content?.map((node, at) => (
              <Part key={at} node={node} pictures={pictures} />
            ))}
          </div>
        </div>
      </SheetBrand>
    ),
  );
}
