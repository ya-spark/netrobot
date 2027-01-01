import {
  boxesOf,
  brandPlaces,
  type Deck,
  diagramWords,
  linesOf,
  lookOf,
  type Slide,
} from '@netrobot/api';
import pptx from 'pptxgenjs';
import type PptxGen from 'pptxgenjs';
import { drawingId } from './drawings.js';
import { type Picture, pictureSize } from './pictures.js';

// What the package says of itself does not fit how Node loads it.
const Pptx = pptx as unknown as typeof PptxGen.default;

// eslint-disable-next-line no-control-regex
const clean = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');
const hex = (colour: string) => colour.slice(1).toUpperCase();

const dataOf = ({ type, bytes }: Picture) =>
  `${type};base64,${Buffer.from(bytes).toString('base64')}`;

/** Text for a box, with its dots and what is bold. */
function runsOf(text: string): PptxGen.default.TextProps[] {
  return linesOf(clean(text)).flatMap(({ bullet, level, runs }) =>
    (runs.length > 0 ? runs : [{ text: '', bold: false }]).map((run, at, all) => ({
      text: run.text,
      options: {
        bold: run.bold,
        // The library starts a new line at each part that has a dot, so only the first has it.
        ...(bullet && at === 0 && { bullet: { indent: 16 } }),
        ...(bullet && { indentLevel: level }),
        ...(at === all.length - 1 && { breakLine: true }),
      },
    })),
  );
}

/** Makes a PowerPoint file in which everything can be edited, also the charts. */
export async function writePowerPoint(
  name: string,
  deck: Deck,
  pictures: Map<string, Picture>,
): Promise<Uint8Array> {
  const look = lookOf(deck);
  const file = new Pptx();
  file.layout = 'LAYOUT_WIDE';
  file.title = clean(name);
  file.author = 'NetroBot';
  file.company = '';
  file.theme = { headFontFace: look.headings, bodyFontFace: look.font };
  const brand = deck.theme === 'brand' ? deck.brand : undefined;
  const logo = brand?.logo === undefined ? undefined : pictures.get(brand.logo);
  /** What every slide of a brand has. */
  const marks = (layout: 'title' | 'quote' | 'text') => {
    const { footer, logo: place } = brandPlaces(layout);
    const all: PptxGen.default.SlideMasterProps['objects'] = [];
    if (logo) {
      const { width, height } = pictureSize(logo);
      const scale = Math.min(place.w / width, place.h / height);
      const [w, h] = [width * scale, height * scale];
      all.push({
        image: {
          data: dataOf(logo),
          // On the opening it begins where the title does, and else it ends at the right.
          ...{ x: footer ? place.x + place.w - w : place.x, y: place.y + (place.h - h) / 2, w, h },
        },
      });
    }
    if (footer && brand?.footer) {
      const { size, ...at } = footer;
      const options = { ...at, fontSize: size, fontFace: look.font, color: hex(look.quiet) };
      all.push({ text: { text: clean(brand.footer), options: { ...options, margin: 0 } } });
    }
    return all;
  };
  // A real title on each slide, for the outline and for screen readers.
  for (const layout of ['title', 'quote', 'text'] as const) {
    const box = boxesOf({ ...blank, layout }).find(({ part }) => part === 'title')!;
    const { x, y, w, h } = box;
    file.defineSlideMaster({
      title: layout,
      background: { color: hex(look.back) },
      objects: [
        ...marks(layout),
        { placeholder: { options: { name: 'title', type: 'title', x, y, w, h }, text: '' } },
      ],
    });
  }

  for (const slide of deck.slides) {
    const { layout } = slide;
    const page = file.addSlide({
      masterName: layout === 'title' || layout === 'quote' ? layout : 'text',
    });
    if (layout === 'title') {
      page.addShape('rect', {
        ...{ x: 0.75, y: 4.12, w: 1.2, h: 0.06 },
        fill: { color: hex(look.accent) },
      });
    }
    for (const box of boxesOf(slide)) {
      const { part, x, y, w, h, size, bold, italic, quiet, align = 'top' } = box;
      const place = { x, y, w, h };
      const letters = {
        fontFace: part === 'title' ? look.headings : look.font,
        fontSize: size,
      };
      if (part === 'title' || part === 'text' || part === 'more') {
        const text = slide[part] ?? '';
        if (text.trim() === '') continue;
        page.addText(runsOf(text), {
          ...place,
          ...letters,
          ...(part === 'title' && { placeholder: 'title' }),
          color: hex(quiet ? look.quiet : look.text),
          ...(bold && { bold }),
          ...(italic && { italic }),
          align: 'left',
          valign: align,
          margin: 0,
          paraSpaceAfter: size / 3,
        });
      } else if (part === 'picture') {
        const found = slide.picture && pictures.get(slide.picture.id);
        if (!found) continue;
        const { width, height } = pictureSize(found);
        const scale = Math.min(w / width, h / height);
        const [wide, high] = [width * scale, height * scale];
        page.addImage({
          data: dataOf(found),
          ...{ x: x + (w - wide) / 2, y: y + (h - high) / 2, w: wide, h: high },
          altText: clean(slide.picture!.alt),
        });
      } else if (part === 'diagram') {
        const text = slide.diagram ?? '';
        const found = pictures.get(drawingId(`${slide.id} ${text}`));
        if (found) {
          const altText = clean(diagramWords(text)).slice(0, 1000);
          page.addImage({ data: dataOf(found), ...place, altText });
        } else if (text.trim() !== '') {
          page.addText(clean(text), {
            ...{ ...place, fontFace: 'Consolas', fontSize: 11, color: hex(look.text) },
            ...{ align: 'left', valign: 'top', margin: 0 },
          });
        }
      } else if (part === 'table') {
        const rows = slide.table ?? [];
        if (rows.length === 0) continue;
        const columns = rows[0]!.length;
        const fontSize = Math.max(9, Math.min(size, Math.floor((h * 72) / rows.length / 2)));
        page.addTable(
          rows.map((row, at) =>
            row.map((cell) => ({
              text: clean(cell),
              options: {
                bold: at === 0,
                border: [
                  { type: 'none' as const },
                  { type: 'none' as const },
                  { type: 'solid' as const, pt: at === 0 ? 1.5 : 0.75, color: hex(look.line) },
                  { type: 'none' as const },
                ],
              },
            })),
          ),
          {
            ...{ x, y, w },
            colW: Array<number>(columns).fill(w / columns),
            fontFace: look.font,
            fontSize,
            color: hex(look.text),
            valign: 'middle',
            autoPage: false,
          },
        );
      } else if (slide.chart && slide.chart.series.length > 0 && slide.chart.labels.length > 0) {
        const { type, labels, series } = slide.chart;
        const isPie = type === 'pie';
        const quietText = { color: hex(look.quiet), fontFace: look.font };
        page.addChart(
          type,
          (isPie ? series.slice(0, 1) : series).map(({ name, values }) => ({
            name: clean(name),
            labels: labels.map(clean),
            values,
          })),
          {
            ...place,
            chartColors: (isPie ? labels : series).map((_, at) =>
              hex(look.series[at % look.series.length]!),
            ),
            showLegend: isPie || series.length > 1,
            legendPos: 'b',
            legendColor: quietText.color,
            legendFontFace: look.font,
            legendFontSize: 12,
            catAxisLabelColor: quietText.color,
            catAxisLabelFontFace: look.font,
            catAxisLabelFontSize: 12,
            valAxisLabelColor: quietText.color,
            valAxisLabelFontFace: look.font,
            valAxisLabelFontSize: 12,
            valAxisLineShow: false,
            valGridLine: { color: hex(look.line), size: 0.75 },
            catGridLine: { style: 'none' },
            ...(type === 'bar' && { barGapWidthPct: 80 }),
            ...(type === 'line' && { lineSize: 2, lineDataSymbolSize: 8 }),
            ...(isPie && {
              dataLabelColor: 'FFFFFF',
              dataBorder: { pt: 1.5, color: hex(look.back) },
            }),
          },
        );
      }
    }
    if (slide.notes.trim() !== '') page.addNotes(clean(slide.notes));
  }
  return (await file.write({ outputType: 'uint8array' })) as Uint8Array;
}

const blank: Slide = { id: '', layout: 'text', title: '', text: '', notes: '' };
