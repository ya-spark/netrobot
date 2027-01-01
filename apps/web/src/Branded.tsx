import {
  type ArtefactContent,
  contrast,
  type Deck,
  type DocNode,
  fontStack,
  paperLook,
  type Sheet,
  type UsedBrand,
} from '@netrobot/api';
import { createContext, type CSSProperties } from 'react';

/** The brand of an artefact, whatever its kind. */
export const brandIn = (content: ArtefactContent): UsedBrand | undefined =>
  'type' in content
    ? ((content as DocNode).attrs?.['brand'] as unknown as UsedBrand | undefined)
    : (content as Deck | Sheet).brand;

/** The colours of charts and diagrams in a document. Without a brand they follow the window. */
export const lookIn = (brand: UsedBrand | undefined): ReturnType<typeof paperLook> =>
  brand
    ? paperLook(brand)
    : {
        ...paperLook(undefined),
        ...{ back: 'var(--card)', text: 'var(--text)', accent: 'var(--accent)' },
        ...{ quiet: 'var(--quiet)', line: 'var(--line)' },
      };

/** Words as a style can hold them, also in a page that is made of text. */
export const inStyle = (text: string) => JSON.stringify(text).replaceAll('<', '\\3c ');

/** What style.css needs to draw a page in a brand. `logo` is the address of the picture. */
export function pageStyle(brand: UsedBrand | undefined, logo: string | undefined) {
  if (!brand) return undefined;
  const heads = contrast(brand.accent, '#ffffff') >= 3 ? brand.accent : brand.text;
  return {
    '--brand-heads': heads,
    '--brand-accent': brand.accent,
    '--brand-text': brand.text,
    '--brand-headings': fontStack(brand.headings),
    '--brand-font': fontStack(brand.font),
    ...(logo && { '--brand-logo': `url("${logo}")` }),
    ...(brand.footer && { '--brand-line': inStyle(brand.footer) }),
  } as CSSProperties;
}

export const pageClass = (brand: UsedBrand | undefined) =>
  brand ? `branded${brand.logo ? ' has-logo' : ''}${brand.footer ? ' has-line' : ''}` : '';

/** The brand of the document or sheet that is shown, for its charts. */
export const SheetBrand = createContext<UsedBrand | undefined>(undefined);
