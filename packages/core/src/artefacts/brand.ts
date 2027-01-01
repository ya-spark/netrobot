import type { Json } from '@netro-runtime/contracts';
import type { ArtefactContent, BrandLook, Deck, DocNode, Sheet, UsedBrand } from '@netrobot/api';
import type { ArtefactKind } from './kinds.js';

const isColour = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const font = (value: unknown) =>
  typeof value === 'string' && /^[\p{L}\p{N} _-]{1,60}$/u.test(value.trim())
    ? value.trim()
    : 'Calibri';

/** With only what is known. What is missing is as usual. */
export function cleanLook(given: unknown): BrandLook {
  const all = (typeof given === 'object' && given !== null ? given : {}) as Record<string, unknown>;
  const { accent, second, text, back, footer } = all;
  return {
    accent: isColour(accent) ? accent.toLowerCase() : '#257de0',
    ...(isColour(second) && { second: second.toLowerCase() }),
    text: isColour(text) ? text.toLowerCase() : '#191919',
    back: isColour(back) ? back.toLowerCase() : '#ffffff',
    headings: font(all['headings'] ?? all['font']),
    font: font(all['font']),
    footer: typeof footer === 'string' ? footer.replace(/\s+/g, ' ').trim().slice(0, 200) : '',
  };
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{1,60}$/.test(value);

export function cleanBrand(given: unknown): UsedBrand | undefined {
  if (typeof given !== 'object' || given === null) return undefined;
  const { id, name, logo } = given as Record<string, unknown>;
  if (!isId(id)) return undefined;
  return {
    id,
    name: typeof name === 'string' ? name.slice(0, 100) : '',
    ...cleanLook(given),
    ...(isId(logo) && { logo }),
  };
}

export const brandOf = (kind: ArtefactKind, content: ArtefactContent): UsedBrand | undefined =>
  kind === 'document'
    ? ((content as DocNode).attrs?.['brand'] as unknown as UsedBrand | undefined)
    : (content as Deck | Sheet).brand;

/** The same in this brand, or in none. Slides with a look of their own take it only if they must. */
export function withBrand(
  kind: ArtefactKind,
  content: ArtefactContent,
  brand: UsedBrand | undefined,
): ArtefactContent {
  if (kind === 'document') {
    const { type, content: parts } = content as DocNode;
    return {
      type,
      ...(brand && { attrs: { brand: brand as unknown as Json } }),
      ...(parts && { content: parts }),
    };
  }
  const { brand: _, ...rest } = content as Deck | Sheet;
  if (kind === 'sheet') return { ...(rest as Sheet), ...(brand && { brand }) };
  const { theme, own, slides } = rest as Deck;
  return {
    theme: theme === 'brand' && !brand ? 'plain' : theme,
    ...(own && { own }),
    ...(brand && { brand }),
    slides,
  };
}
