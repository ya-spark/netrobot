import { fetchPublic } from '@netro-runtime/plugin-sdk/web';

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** The words of a page, without its code and layout. */
export function textOf(html: string): string {
  return html
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?(p|div|br|li|h[1-6]|tr|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== '#') return entities[name.toLowerCase()] ?? whole;
      const code = Number(name[1]?.toLowerCase() === 'x' ? `0${name.slice(1)}` : name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n[\n ]*/g, '\n')
    .trim();
}

export async function readPage(
  address: string,
  { allowed, characters = 20_000 }: { allowed?: (ip: string) => boolean; characters?: number } = {},
): Promise<{ url: string; text: string }> {
  const { url, type, body } = await fetchPublic(address, allowed && { allowed });
  if (!/^(text\/|application\/(json|xhtml|xml|rss\+xml|atom\+xml))/.test(type)) {
    throw new Error('That is not a page of text.');
  }
  const read = body.toString('utf8');
  return { url, text: (type.includes('html') ? textOf(read) : read).slice(0, characters) };
}
