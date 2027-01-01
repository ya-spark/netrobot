/** How all that someone makes looks: their colours, letters, logo and the line at the end. */
export interface BrandLook {
  /** Colours are such as "#1f4e79". */
  accent: string;
  second?: string;
  text: string;
  /** Behind slides. Pages are white. */
  back: string;
  /** The letters of headings, and of everything else. */
  headings: string;
  font: string;
  footer: string;
}

/** As an artefact keeps it, so that it changes only when the person says so. */
export interface UsedBrand extends BrandLook {
  id: string;
  name: string;
  /** A picture of the artefact. */
  logo?: string;
}

export interface Brand extends BrandLook {
  id: string;
  name: string;
  /** Another one each time the logo changes. */
  logo?: string;
  /** What is new gets this one by itself. */
  isUsual: boolean;
  /** How many artefacts have it. */
  used: number;
}

/** Letters that Word and PowerPoint have, or that most computers have. */
export const brandFonts = [
  'Calibri',
  'Arial',
  'Cambria',
  'Georgia',
  'Helvetica',
  'Inter',
  'Segoe UI',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
];

const alike: Record<string, string> = {
  Calibri: 'Carlito, system-ui, sans-serif',
  Cambria: 'Caladea, Georgia, serif',
  Georgia: 'serif',
  Helvetica: 'Arial, "Liberation Sans", sans-serif',
  Arial: '"Liberation Sans", sans-serif',
  'Times New Roman': '"Liberation Serif", serif',
};
/** With what takes its place where it is not installed. */
export const fontStack = (font: string) => `"${font}", ${alike[font] ?? 'system-ui, sans-serif'}`;

/** A place to fill in a template, such as {{Client}}. */
export const fieldPattern = /\{\{([^{}\n]{1,60})\}\}/g;

/** Something new can start from it. */
export interface Template {
  id: string;
  kind: 'document' | 'slides' | 'sheet';
  name: string;
  about: string;
  /** What is asked before it is used. */
  fields: string[];
  /** Made by the person, and not one that came with NetroBot. */
  isOwn: boolean;
}
