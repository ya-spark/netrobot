import { extname } from 'node:path';
import { unzipSync } from 'fflate';
import { getDocumentProxy } from 'unpdf';

const texts = ['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.log'];
/** What NetroBot can read. */
export const kinds: readonly string[] = ['.pdf', '.docx', '.pptx', ...texts];
/** What an agent can write. */
export const writable: readonly string[] = ['.txt', '.md', '.markdown', '.csv'];

export const readable = (name: string) => kinds.includes(extname(name).toLowerCase());

export interface Extracted {
  text: string;
  /** Only the first part was kept. */
  cut: boolean;
}

const mostText = 2_000_000;
const mostXml = 50 * 1024 * 1024;

/** With words for the person, as every error thrown here. */
const bad = (message: string) => new Error(message);

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** Text with the letters that XML and HTML write in another way. */
export const decoded = (text: string) =>
  text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi,
    (all, hex, dec, name) => {
      if (name) return entities[(name as string).toLowerCase()]!;
      const code = hex ? parseInt(hex as string, 16) : Number(dec);
      return code <= 0x10ffff ? String.fromCodePoint(code) : (all as string);
    },
  );

/** Only some of the files in an Office file. */
function unpack(bytes: Uint8Array, program: string, wanted: RegExp): Record<string, Uint8Array> {
  let size = 0;
  try {
    return unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (!wanted.test(name)) return false;
        size += originalSize;
        if (size > mostXml) throw bad('It is too large.');
        return true;
      },
    });
  } catch {
    throw bad(`It could not be opened as a ${program} file. It may have a password.`);
  }
}

function word(bytes: Uint8Array): string {
  const xml = unpack(bytes, 'Word', /^word\/document\.xml$/)['word/document.xml'];
  if (!xml) throw bad('It is not a Word file.');
  const parts: string[] = [];
  const marks =
    /<w:t(?: [^>]*)?>([^<]*)<\/w:t>|(<w:tab\/>|<\/w:tc>)|(<w:(?:br|cr)(?: [^>]*)?\/>|<\/w:p>)/g;
  for (const [, text, tab] of new TextDecoder().decode(xml).matchAll(marks)) {
    parts.push(text !== undefined ? decoded(text) : tab ? '\t' : '\n');
  }
  return parts.join('');
}

function powerPoint(bytes: Uint8Array): string {
  const found = unpack(bytes, 'PowerPoint', /^ppt\/slides\/slide\d+\.xml$/);
  const number = (name: string) => Number(/\d+/.exec(name)![0]);
  const slides = Object.keys(found).sort((a, b) => number(a) - number(b));
  if (slides.length === 0) throw bad('It is not a PowerPoint file.');
  return slides
    .map((name, at) => {
      const xml = new TextDecoder().decode(found[name]);
      const parts = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>|<\/a:p>|<a:br ?\/>/g)];
      const text = parts.map(([, text]) => (text === undefined ? '\n' : decoded(text))).join('');
      return `[Slide ${at + 1}]\n${text.trim()}`;
    })
    .join('\n\n');
}

async function pdf(bytes: Uint8Array): Promise<string> {
  const file = await getDocumentProxy(bytes).catch((error: Error) => {
    throw bad(
      error.name === 'PasswordException'
        ? 'It has a password.'
        : 'It could not be opened as a PDF.',
    );
  });
  const pages: string[] = [];
  let size = 0;
  for (let number = 1; number <= file.numPages && size <= mostText; number++) {
    const page = await file.getPage(number);
    const { items } = await page.getTextContent();
    const text = items
      .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
      .join('')
      .trim();
    page.cleanup();
    if (text === '') continue;
    size += text.length;
    pages.push(`[Page ${number}]\n${text}`);
  }
  if (pages.length === 0) throw bad('It has no text in it. It may be a scan or a picture.');
  return pages.join('\n\n');
}

function plainText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.includes(0)) throw bad('It is not a text file.');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // As older programs on Windows save it.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The words in a document. Throws with the reason if there are none to be had. */
export async function extract(name: string, bytes: Uint8Array): Promise<Extracted> {
  const kind = extname(name).toLowerCase();
  const text =
    kind === '.pdf'
      ? await pdf(bytes)
      : kind === '.docx'
        ? word(bytes)
        : kind === '.pptx'
          ? powerPoint(bytes)
          : plainText(bytes);
  return { text: text.slice(0, mostText), cut: text.length > mostText };
}
