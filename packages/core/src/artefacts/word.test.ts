import { unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import { fromMarkdown, toMarkdown } from './markdown.js';
import { pictureSize } from './pictures.js';
import { readWord } from './read-word.js';
import { writeWord } from './write-word.js';

const png = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

const text = `# Offer

Hello **Sam**, see [our site](https://example.com/a) and *do* write.\\
A new line & ~~old~~.

## Steps

- First
  - Inside
- Second

1. One
2. Two

| Item | Price |
| --- | --- |
| Bread | 2 |

![A dot](picture:p1)

\\newpage

The end`;

test('a document goes to Word and comes back', async () => {
  const pictures = new Map([['p1', { type: 'image/png', bytes: png }]]);
  const bytes = await writeWord('Offer & more', fromMarkdown(text), pictures);
  const files = unzipSync(bytes);
  const all = (pattern: RegExp) =>
    Object.entries(files)
      .filter(([name]) => pattern.test(name))
      .map(([, file]) => new TextDecoder().decode(file))
      .join('');
  expect(all(/header/)).toContain('Offer &amp; more');
  expect(all(/footer/)).toContain('PAGE');

  const back = await readWord(bytes);
  expect(back.pictures).toHaveLength(1);
  const again = toMarkdown(back.content).replace(back.pictures[0]!.id, 'p1');
  expect(again).toBe(text);
  const rows = back.content.content!.find(({ type }) => type === 'table')!.content!;
  expect(rows.map(({ content }) => content![0]!.type)).toEqual(['tableHeader', 'tableCell']);
  expect(back.leftOut).toContain('Headers and footers');
});

test('files that are not what they say are refused', async () => {
  await expect(readWord(new TextEncoder().encode('no'))).rejects.toThrow('could not be opened');
  await expect(readWord(zipSync({ 'a.txt': png }))).rejects.toThrow('not a Word file');
});

test('the size of a picture is read from it', () => {
  expect(pictureSize({ type: 'image/png', bytes: png })).toEqual({ width: 1, height: 1 });
  expect(pictureSize({ type: 'image/jpeg', bytes: png.slice(0, 5) }).width).toBeGreaterThan(0);
});
