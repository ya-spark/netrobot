import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { brightness, type Deck, type Slide, type SlideChart, type SlideLook } from '@netrobot/api';
import { cleanDeck } from './deck.js';
import { type Picture, pictureType } from './pictures.js';
import { bad, unpacked } from './unpack.js';
import { at, every, readXml, type XmlNode } from './xml.js';

export interface FromPowerPoint {
  content: Deck;
  pictures: (Picture & { id: string })[];
  /** For the person, in plain words. */
  leftOut: string[];
}

type Files = Record<string, Uint8Array>;
const start = 'ppt/presentation.xml';

const read = (files: Files, path: string): XmlNode | undefined =>
  files[path] && readXml(new TextDecoder().decode(files[path]));

/** What a part of the file points to, by the id it uses for it. */
function links(files: Files, path: string) {
  const { dir, base } = posix.parse(path);
  const found = read(files, `${dir}/_rels/${base}.rels`);
  return every(found, 'Relationship')
    .filter(({ attrs }) => attrs['TargetMode'] !== 'External')
    .map(({ attrs }) => {
      const target = attrs['Target'] ?? '';
      return {
        id: attrs['Id'] ?? '',
        type: (attrs['Type'] ?? '').replace(/^.*\//, ''),
        path: target.startsWith('/') ? target.slice(1) : posix.join(dir, target),
      };
    });
}

interface Words {
  kind: string;
  text: string;
  hasBullets: boolean;
  x: number | undefined;
  y: number | undefined;
}

/** The lines in a shape, as slides here write them. */
function linesIn(body: XmlNode | undefined, bulletsAsUsual: boolean) {
  let hasBullets = false;
  const lines = (body?.children ?? [])
    .filter(({ name }) => name === 'p')
    .map((paragraph) => {
      const about = at(paragraph, 'pPr');
      const has = (name: string) => at(about, name) !== undefined;
      const runs = paragraph.children
        .map((run) => {
          if (run.name === 'br') return '\n';
          if (run.name !== 'r' && run.name !== 'fld') return '';
          const text = at(run, 't')?.text ?? '';
          const isBold = ['1', 'true'].includes(at(run, 'rPr')?.attrs['b'] ?? '');
          return isBold && text.trim() !== '' && !text.includes('*')
            ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1**$2**$3')
            : text;
        })
        .join('')
        // Two bold parts beside each other are one.
        .replaceAll('****', '');
      if (runs.trim() === '') return '';
      const isBullet = has('buChar') || has('buAutoNum') || (bulletsAsUsual && !has('buNone'));
      hasBullets ||= isBullet;
      const level = Math.min(4, Number(about?.attrs['lvl'] ?? 0) || 0);
      return isBullet ? `${'  '.repeat(level)}- ${runs.replaceAll('\n', ' ')}` : runs;
    });
  return {
    text: lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    hasBullets,
  };
}

const plain = (text: string) => text.replaceAll('**', '').replace(/\s+/g, ' ').trim();

function chartIn(xml: XmlNode | undefined): SlideChart | undefined {
  const area = every(xml, 'plotArea')[0];
  const found = area?.children.find(({ name }) => /Chart$/.test(name));
  if (!found) return undefined;
  const cached = (node: XmlNode | undefined) => {
    const all: string[] = [];
    for (const one of every(node, 'pt')) all[Number(one.attrs['idx'])] = at(one, 'v')?.text ?? '';
    return Array.from(all, (value) => value ?? '');
  };
  const series = found.children.filter(({ name }) => name === 'ser');
  const values = series.map((one) => cached(at(one, 'val') ?? at(one, 'yVal')));
  const labels = cached(at(series[0], 'cat') ?? at(series[0], 'xVal'));
  const count = Math.max(labels.length, ...values.map(({ length }) => length));
  if (count === 0) return undefined;
  return {
    type: /^(pie|doughnut)/.test(found.name)
      ? 'pie'
      : /^(line|area|scatter)/.test(found.name)
        ? 'line'
        : 'bar',
    labels: Array.from({ length: count }, (_, n) => labels[n] || String(n + 1)),
    series: series.map((one, n) => ({
      name: every(at(one, 'tx'), 'v')[0]?.text ?? `Series ${n + 1}`,
      values: values[n]!.map(Number),
    })),
  };
}

/** The colours and letters of the file, if text can be read in them. */
function lookIn(files: Files, master: string | undefined): SlideLook | undefined {
  if (!master) return undefined;
  const theme = links(files, master).find(({ type }) => type === 'theme')?.path;
  const xml = theme ? read(files, theme) : undefined;
  const scheme = every(xml, 'clrScheme')[0];
  const page = at(read(files, master), 'sldMaster');
  const map = at(page, 'clrMap')?.attrs ?? {};
  const named = (name: string) => {
    const colour = at(scheme, map[name] ?? name)?.children[0];
    const value = colour?.name === 'sysClr' ? colour.attrs['lastClr'] : colour?.attrs['val'];
    return value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : undefined;
  };
  const filled = at(page, 'cSld', 'bg');
  const own = at(filled, 'bgPr', 'solidFill', 'srgbClr')?.attrs['val'];
  const chosen = (at(filled, 'bgPr', 'solidFill', 'schemeClr') ?? at(filled, 'bgRef', 'schemeClr'))
    ?.attrs['val'];
  const back = own ? `#${own.toLowerCase()}` : named(chosen ?? 'bg1');
  const [text, accent] = [named('tx1'), named('accent1')];
  if (!back || !text || !accent) return undefined;
  const [a, b] = [brightness(back), brightness(text)].sort((x, y) => y - x) as [number, number];
  if ((a + 0.05) / (b + 0.05) < 4.5) return undefined;
  const font = at(every(xml, 'minorFont')[0], 'latin')?.attrs['typeface'] ?? '';
  return { back, text, accent, font };
}

/** Reads the slides of a PowerPoint file: words, pictures, tables, charts and notes. */
export function readPowerPoint(bytes: Uint8Array): FromPowerPoint {
  const files = unpacked(bytes, 'PowerPoint', start);
  try {
    return deckFrom(files);
  } catch {
    throw bad('It could not be read as a PowerPoint file.');
  }
}

function deckFrom(files: Files): FromPowerPoint {
  const pictures: FromPowerPoint['pictures'] = [];
  const known = new Map<string, string | undefined>();
  const lost = new Set<string>();
  const main = links(files, start);
  const order = every(read(files, start), 'sldId').flatMap(({ attrs }) => {
    const found = main.find(({ id }) => id === attrs['r:id']);
    return found && files[found.path] ? [found.path] : [];
  });

  const take = (path: string): string | undefined => {
    if (known.has(path)) return known.get(path);
    const bytes = files[path];
    const type = bytes && pictureType(bytes);
    const id = type ? randomUUID() : undefined;
    if (type) pictures.push({ id: id!, type, bytes });
    known.set(path, id);
    return id;
  };

  const slides = order.map((path, number): Slide => {
    const xml = read(files, path);
    const near = links(files, path);
    const target = (id: string | undefined) => near.find((one) => one.id === id)?.path ?? '';
    const words: Words[] = [];
    const images: { id: string; alt: string }[] = [];
    const tables: string[][][] = [];
    const charts: SlideChart[] = [];

    const look = (nodes: XmlNode[]) => {
      for (const node of nodes) {
        if (node.name === 'grpSp') look(node.children);
        else if (node.name === 'AlternateContent') look(at(node, 'Choice')?.children ?? []);
        else if (node.name === 'sp') {
          const place = every(at(node, 'nvSpPr'), 'ph')[0];
          const kind = place ? (place.attrs['type'] ?? 'body') : '';
          if (['dt', 'ftr', 'sldNum', 'hdr'].includes(kind)) continue;
          const isBody = kind === 'body' || kind === 'obj';
          const { text, hasBullets } = linesIn(at(node, 'txBody'), isBody);
          const off = at(node, 'spPr', 'xfrm', 'off')?.attrs;
          if (text === '') {
            if (!place) lost.add('Drawn shapes, lines and arrows');
            continue;
          }
          const [x, y] = [off && Number(off['x']), off && Number(off['y'])];
          words.push({ kind, text, hasBullets, x, y });
        } else if (node.name === 'pic') {
          const id = take(target(every(node, 'blip')[0]?.attrs['r:embed']));
          const about = at(node, 'nvPicPr', 'cNvPr')?.attrs;
          if (id) images.push({ id, alt: about?.['descr'] ?? '' });
          else lost.add('Pictures of a kind that browsers do not show');
          if (every(node, 'videoFile').length + every(node, 'audioFile').length > 0) {
            lost.add('Videos and sound');
          }
        } else if (node.name === 'graphicFrame') {
          const table = every(node, 'tbl')[0];
          const chart = every(node, 'chart')[0];
          if (table) {
            tables.push(
              every(table, 'tr').map((row) =>
                row.children
                  .filter(({ name }) => name === 'tc')
                  .map((cell) => linesIn(at(cell, 'txBody'), false).text.replaceAll('**', '')),
              ),
            );
          } else if (chart) {
            const found = chartIn(read(files, target(chart.attrs['r:id'])));
            if (found) charts.push(found);
            else lost.add('Some charts');
          } else lost.add('SmartArt and objects from other programs');
        } else if (node.name === 'cxnSp') lost.add('Drawn shapes, lines and arrows');
      }
    };
    look(at(xml, 'sld', 'cSld', 'spTree')?.children ?? []);
    if (every(xml, 'timing').length + every(xml, 'transition').length > 0) {
      lost.add('Animations and transitions');
    }
    if (at(xml, 'sld', 'cSld', 'bg')) lost.add('Backgrounds of single slides');

    // Read from the top down, and what has no place of its own first.
    const sorted = words
      .map((one, n) => ({ ...one, n }))
      .sort((a, b) => (a.y ?? -1) - (b.y ?? -1) || (a.x ?? -1) - (b.x ?? -1) || a.n - b.n);
    const title =
      sorted.find(({ kind }) => /title$/i.test(kind) && kind !== 'subTitle') ??
      sorted.find(({ kind, text, hasBullets }) => kind === '' && !hasBullets && text.length < 100);
    const rest = sorted.filter((one) => one !== title);
    const [chart, table, image] = [charts[0], tables[0], images[0]];
    if (charts.length + tables.length + images.length > 1) {
      lost.add('More than one picture, table or chart on a slide: only one was kept');
    }
    const [left, right] = rest;
    const isTwo =
      !chart &&
      !table &&
      !image &&
      rest.length === 2 &&
      (left!.x !== undefined && right!.x !== undefined
        ? Math.abs(left!.x - right!.x) > 1_500_000
        : left!.kind === right!.kind && left!.kind !== '');
    const [one, other] = isTwo && (left!.x ?? 0) > (right!.x ?? 0) ? [right, left] : [left, right];
    const text = isTwo ? one!.text : rest.map((one) => one.text).join('\n\n');
    const isTitle =
      !chart &&
      !table &&
      !image &&
      !isTwo &&
      !rest.some(({ hasBullets }) => hasBullets) &&
      (title?.kind === 'ctrTitle' || (number === 0 && text.length < 200));
    const notes = near.find(({ type }) => type === 'notesSlide')?.path;
    const said = every(notes ? read(files, notes) : undefined, 'sp')
      .filter((shape) => every(shape, 'ph')[0]?.attrs['type'] === 'body')
      .map((shape) => linesIn(at(shape, 'txBody'), false).text.replaceAll('**', ''))
      .join('\n');
    return {
      id: randomUUID(),
      layout: chart
        ? 'chart'
        : table
          ? 'table'
          : image
            ? 'picture'
            : isTitle
              ? 'title'
              : isTwo
                ? 'two'
                : 'text',
      title: plain(title?.text ?? ''),
      text,
      ...(isTwo && { more: other!.text }),
      ...(chart ? { chart } : table ? { table } : image ? { picture: image } : {}),
      notes: said,
    };
  });
  if (slides.length === 0) throw bad('That file has no slides.');
  const master = main.find(({ type }) => type === 'slideMaster')?.path;
  const own = lookIn(files, master);
  // Those that are on no slide are not kept.
  const used = new Set(slides.map(({ picture }) => picture?.id));
  return {
    content: cleanDeck({ theme: own ? 'own' : 'plain', own, slides }),
    pictures: pictures.filter(({ id }) => used.has(id)),
    leftOut: ['The exact place and colour of each thing', ...lost],
  };
}
