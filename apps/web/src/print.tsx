import type { ArtefactContent, Deck, DocNode } from '@netrobot/api';
import { Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PicturesFrom, SlideView } from './SlideView.js';
import css from './style.css?inline';

/** What the server gives to have an artefact printed. */
export interface PrintJob {
  kind: 'document' | 'slides';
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
    case 'table':
      return (
        <table>
          <tbody>{inside}</tbody>
        </table>
      );
    case 'tableRow':
      return <tr>{inside}</tr>;
    case 'tableHeader':
      return <th>{inside}</th>;
    case 'tableCell':
      return <td>{inside}</td>;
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
.paper :is(tr, img, pre, blockquote) { break-inside: avoid; }
.paper :is(p, li) { orphans: 2; widows: 2; }
.paper img { max-height: 230mm; object-fit: contain; object-position: left; }
.next-page { break-after: page; margin: 0; }`;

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

/** A page that needs nothing from anywhere, for a browser that makes a PDF or pictures of it. */
export function printPage({ kind, name, content, pictures, paper, notes }: PrintJob): string {
  const isDeck = kind === 'slides';
  const deck = content as Deck;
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
            __html: `:root { color-scheme: light; } body { background: #fff; print-color-adjust: exact; }${
              isDeck ? (notes ? forNotes(paper) : forSlides) : forDocument(paper)
            }`,
          }}
        />
      </head>
      <body>
        {isDeck ? (
          <PicturesFrom value={(_, id) => pictures.get(id) ?? ''}>
            {deck.slides.map((slide) => (
              <div className="print-slide" key={slide.id}>
                <SlideView artefactId="" deck={deck} slide={slide} />
                {notes && slide.notes.trim() !== '' && <p>{slide.notes}</p>}
              </div>
            ))}
          </PicturesFrom>
        ) : (
          <div className="paper">
            {(content as DocNode).content?.map((node, at) => (
              <Part key={at} node={node} pictures={pictures} />
            ))}
          </div>
        )}
      </body>
    </html>
  );
  return `<!doctype html>${renderToStaticMarkup(page)}`;
}
