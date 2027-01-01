import type { Deck, DocNode } from '@netrobot/api';
import { expect, test } from 'vitest';
import { printPage } from './print.js';

const pictures = new Map([['p', 'data:image/png;base64,AA']]);
const common = { name: 'A </title><script>', pictures, paper: 'a4' as const };

test('a document is printed with its pictures, and nothing in it runs', () => {
  const content: DocNode = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '<script>1</script>' }] },
      { type: 'picture', attrs: { id: 'p', alt: 'Us' } },
    ],
  };
  const html = printPage({ ...common, kind: 'document', content, notes: false });
  expect(html).toContain('size: 210mm 297mm');
  expect(html).toContain('data:image/png;base64,AA');
  expect(html).toContain('&lt;script&gt;1');
  expect(html).not.toContain('<script');
});

test('notes are printed only when asked for', () => {
  const slide = { id: 'a', title: 'T', text: '', notes: 'Say hello' };
  const content: Deck = {
    theme: 'plain',
    slides: [{ ...slide, layout: 'picture', picture: { id: 'p', alt: 'Us' } }],
  };
  const print = (notes: boolean) => printPage({ ...common, kind: 'slides', content, notes });
  expect(print(false)).toContain('data:image/png;base64,AA');
  expect(print(false)).not.toContain('Say hello');
  expect(print(true)).toContain('Say hello');
});
