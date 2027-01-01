import type { UsedBrand } from './brands.js';

/** What a slide shows, and in which places. */
export type SlideLayout =
  'title' | 'text' | 'two' | 'picture' | 'table' | 'chart' | 'diagram' | 'quote';
export const slideLayouts: readonly SlideLayout[] = [
  'title',
  'text',
  'two',
  'picture',
  'table',
  'chart',
  'diagram',
  'quote',
];

export interface SlideChart {
  type: 'bar' | 'line' | 'pie';
  labels: string[];
  /** Each has one value for each label. */
  series: { name: string; values: number[] }[];
}

export interface Slide {
  id: string;
  layout: SlideLayout;
  title: string;
  /** Lines, where one that starts with "- " has a dot and two spaces before that set it deeper. */
  text: string;
  /** The right side, if there are two. */
  more?: string;
  picture?: { id: string; alt: string };
  table?: string[][];
  chart?: SlideChart;
  /** As text, in the part of Mermaid that diagrams.ts knows. */
  diagram?: string;
  /** The cells of a sheet that its table or chart follows. */
  numbers?: { sheet: string; part: string; name?: string };
  /** For the one who speaks. */
  notes: string;
}

/** Colours, such as "#ffffff", and the letters. */
export interface SlideLook {
  back: string;
  text: string;
  accent: string;
  font: string;
}

export type SlideTheme = 'plain' | 'dark' | 'warm';
export interface Deck {
  /** "own" is the look of the file it came from. */
  theme: SlideTheme | 'own' | 'brand';
  own?: SlideLook;
  brand?: UsedBrand;
  slides: Slide[];
}

export const slideThemes: Record<SlideTheme, SlideLook> = {
  plain: { back: '#ffffff', text: '#191919', accent: '#257de0', font: 'Calibri' },
  dark: { back: '#191919', text: '#efefef', accent: '#338ced', font: 'Calibri' },
  warm: { back: '#fbf6ec', text: '#2b2118', accent: '#b4531f', font: 'Georgia' },
};

/** Told apart by people who see colours in another way too. The order counts. */
const onLight = [
  '#257de0',
  '#f47230',
  '#00b894',
  '#f2a600',
  '#ee7fac',
  '#008a17',
  '#6a4ce2',
  '#ec4647',
];
const onDark = [
  '#338ced',
  '#e76624',
  '#00a888',
  '#d28e05',
  '#e24d8b',
  '#0aac23',
  '#9887ef',
  '#eb6263',
];

const parts = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
const mixed = (a: string, b: string, share: number) => {
  const [from, to] = [parts(a), parts(b)];
  return `#${from
    .map((value, at) => Math.round(value * share + to[at]! * (1 - share)))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
};

/** How bright it looks, from 0 to 1. */
export const brightness = (colour: string): number => {
  const [red, green, blue] = parts(colour).map((value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
};

/** How well one can be seen on the other, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [dark, light] = [brightness(a), brightness(b)].sort((one, two) => one - two);
  return (light! + 0.05) / (dark! + 0.05);
}

/** A colour as people see it: how light, how red and how yellow. */
function seen(colour: string): [number, number, number] {
  const [r, g, b] = parts(colour).map((value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * b);
  const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b);
  const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
  return [
    0.2105 * l + 0.7936 * m - 0.0041 * s,
    1.978 * l - 2.4286 * m + 0.4506 * s,
    0.0259 * l + 0.7828 * m - 0.8087 * s,
  ];
}

/** The colours of a brand, and then those that are not like them, also for who sees no red. */
function seriesWith(back: string, { accent, second }: Pick<UsedBrand, 'accent' | 'second'>) {
  const usual = brightness(back) > 0.3 ? onLight : onDark;
  const far = (a: string, b: string, red: number) => {
    const [one, two] = [seen(a), seen(b)];
    return Math.hypot(one[0] - two[0], (one[1] - two[1]) * red, one[2] - two[2]);
  };
  const first = [accent, ...(second ? [second] : [])].filter(
    (colour, at, all) =>
      contrast(colour, back) > 1.6 && all.slice(0, at).every((one) => far(one, colour, 1) > 0.1),
  );
  const others = usual.filter((colour) => first.every((one) => far(one, colour, 1) > 0.12));
  const isClear = (colour: string) => first.every((one) => far(one, colour, 0) > 0.08);
  return [...first, ...others.filter(isClear), ...others.filter((colour) => !isClear(colour))];
}

/** Every colour a deck is drawn with. */
export function lookOf({ theme, own, brand }: Pick<Deck, 'theme' | 'own' | 'brand'>) {
  const used = theme === 'brand' ? brand : undefined;
  const look =
    used ??
    (theme === 'own'
      ? (own ?? slideThemes.plain)
      : theme === 'brand'
        ? slideThemes.plain
        : slideThemes[theme]);
  return {
    ...{ back: look.back, text: look.text, accent: look.accent, font: look.font },
    headings: used?.headings ?? look.font,
    quiet: mixed(look.text, look.back, 0.68),
    line: mixed(look.text, look.back, 0.14),
    series: used ? seriesWith(look.back, used) : brightness(look.back) > 0.3 ? onLight : onDark,
  };
}

/** On a white page, or in a sheet. */
export const paperLook = (brand: UsedBrand | undefined) =>
  lookOf(brand ? { theme: 'brand', brand: { ...brand, back: '#ffffff' } } : { theme: 'plain' });
export const chartColours = (brand: UsedBrand | undefined) => paperLook(brand).series;

/** Where the logo and the line of a brand are, in inches. The opening has a larger logo. */
export const brandPlaces = (layout: SlideLayout) =>
  layout === 'title'
    ? { logo: { x: 0.75, y: 0.6, w: 4, h: 0.85 } }
    : {
        logo: { x: 10.583, y: 6.93, w: 2, h: 0.36 },
        footer: { x: 0.75, y: 6.93, w: 9, h: 0.36, size: 10 },
      };

export interface SlideLine {
  bullet: boolean;
  level: number;
  runs: { text: string; bold: boolean }[];
}

/** The lines of a text, with what is between two stars in bold. */
export const linesOf = (text: string): SlideLine[] =>
  text.split('\n').map((line) => {
    const [mark, space] = /^(\s*)[-*•]\s/.exec(line) ?? [];
    const rest = mark === undefined ? undefined : line.slice(mark.length).trimStart();
    const words = rest ?? line;
    const runs = words
      .split(/(\*\*[^*]+\*\*)/)
      .filter(Boolean)
      .map((part) => {
        const bold = part.length > 4 && part.startsWith('**') && part.endsWith('**');
        return { text: bold ? part.slice(2, -2) : part, bold };
      });
    const level = rest === undefined ? 0 : Math.min(4, Math.floor(space!.length / 2));
    return { bullet: rest !== undefined, level, runs };
  });

/** In inches, as PowerPoint counts. */
export const slideSize = { width: 13.333, height: 7.5 };
const point = 72;

export interface SlideBox {
  part: 'title' | 'text' | 'more' | 'picture' | 'table' | 'chart' | 'diagram';
  x: number;
  y: number;
  w: number;
  h: number;
  /** The size of its letters, in points. */
  size: number;
  bold?: boolean;
  italic?: boolean;
  quiet?: boolean;
  align?: 'middle' | 'bottom';
}

/** The largest size with which a text fits in its box, from how wide letters are on average. */
export function sizeFor(text: string, w: number, h: number, most: number): number {
  for (let size = most; size > 10; size -= size > 24 ? 2 : 1) {
    const height = linesOf(text).reduce((sum, { runs, level, bullet }) => {
      const width = w * point - (bullet ? (level + 1) * size : 0);
      const letters = runs.reduce((count, run) => count + run.text.length, 0);
      return sum + Math.max(1, Math.ceil((letters * size * 0.5) / width)) * size * 1.25 + size / 3;
    }, 0);
    if (height <= h * point) return size;
  }
  return 10;
}

/** Where everything on a slide is. The screen and the PowerPoint file both use this. */
export function boxesOf(slide: Slide): SlideBox[] {
  const { layout, title, text, more = '' } = slide;
  const side = 0.75;
  const wide = slideSize.width - 2 * side;
  if (layout === 'title') {
    const [head, below] = [
      { x: side, y: 1.6, w: wide, h: 2.4 },
      { x: side, y: 4.3, w: wide, h: 1.6 },
    ];
    return [
      { part: 'title', ...head, size: sizeFor(title, wide, 2.4, 54), bold: true, align: 'bottom' },
      { part: 'text', ...below, size: sizeFor(text, wide, 1.6, 24), quiet: true },
    ];
  }
  if (layout === 'quote') {
    const [said, who] = [
      { x: 1.6, y: 1.3, w: 10.1, h: 3.9 },
      { x: 1.6, y: 5.4, w: 10.1, h: 0.8 },
    ];
    return [
      { part: 'text', ...said, size: sizeFor(text, 10.1, 3.9, 36), italic: true, align: 'middle' },
      { part: 'title', ...who, size: sizeFor(title, 10.1, 0.8, 20), quiet: true },
    ];
  }
  const head: SlideBox = {
    part: 'title',
    ...{ x: side, y: 0.5, w: wide, h: 1.1 },
    size: sizeFor(title, wide, 1.1, 34),
    bold: true,
    align: 'middle',
  };
  const [y, h] = [1.85, 5];
  if (layout === 'text') {
    return [head, { part: 'text', x: side, y, w: wide, h, size: sizeFor(text, wide, h, 24) }];
  }
  if (layout === 'two') {
    const w = (wide - 0.6) / 2;
    const size = Math.min(sizeFor(text, w, h, 22), sizeFor(more, w, h, 22));
    return [
      head,
      { part: 'text', x: side, y, w, h, size },
      { part: 'more', x: side + w + 0.6, y, w, h, size },
    ];
  }
  if (text.trim() === '') return [head, { part: layout, x: side, y, w: wide, h, size: 16 }];
  const w = 4.6;
  return [
    head,
    { part: 'text', x: side, y, w, h, size: sizeFor(text, w, h, 20) },
    { part: layout, x: side + w + 0.5, y, w: wide - w - 0.5, h, size: 14 },
  ];
}
