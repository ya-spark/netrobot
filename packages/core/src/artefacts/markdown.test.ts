import type { DocNode } from '@netrobot/api';
import { expect, test } from 'vitest';
import { cleaned, picturesIn } from './content.js';
import { artefactKinds } from './kinds.js';
import { fromMarkdown, replaced, toMarkdown } from './markdown.js';

const full = `# Offer for Acme & Co

Hello **Sam**, see [our site](https://example.com/a) and *do* write \`a*b\`.\\
A new line, and ***both* at once**.

- First
  - Inside
- Second

  With more in it

3. Three
4. Four

> Said by someone
>
> Twice

\`\`\`js
const a = \`x\`;

go();
\`\`\`

| Item | Price |
| --- | --- |
| Bread \\| rolls | **2** |
| Two<br>lines | ![A dot](picture:p2) |

![A cake](picture:p1)

\\newpage

---

The end`;

test('a document is the same after it went out as text and came back', () => {
  const doc = fromMarkdown(full);
  expect(toMarkdown(doc)).toBe(full);
  expect(fromMarkdown(toMarkdown(doc))).toEqual(doc);
  expect(picturesIn(doc)).toEqual(['p2', 'p1']);
});

test('text that looks like marks stays text', () => {
  const lines = [
    '# no',
    '- no',
    '1. no',
    '> no',
    '*no* _no_ a_b_c',
    '<b>no</b> &amp; 2 < 3',
    '~~no~~ `no` [no](x)',
    '+ no',
    '===',
  ];
  const content = lines.map((text): DocNode => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  }));
  const doc = { type: 'doc', content };
  expect(fromMarkdown(toMarkdown(doc))).toEqual(doc);
});

test('a changed passage leaves the rest as it was', () => {
  const doc = fromMarkdown(full);
  const result = replaced(doc, 'write `a*b`', 'call us');
  if (typeof result === 'string') throw new Error(result);
  expect(toMarkdown(result)).toBe(full.replace('write `a*b`', 'call us'));
  expect(artefactKinds.document.differing(doc, result)).toEqual([1]);
  const typed = fromMarkdown('It’s a start');
  expect(replaced(typed, "It's a start", 'x')).toEqual(fromMarkdown('x'));
  expect(replaced(doc, 'nothing like it', 'x')).toBe('missing');
  expect(replaced(doc, 'S', 'x')).toBe('twice');
  const gone = replaced(doc, '\\newpage\n\n---', '');
  if (typeof gone === 'string') throw new Error(gone);
  expect(toMarkdown(gone)).toBe(full.replace('\\newpage\n\n---\n\n', ''));
});

test('only what is known and harmless is kept', () => {
  const link = (href: string) => ({
    type: 'text',
    text: 'x',
    marks: [{ type: 'link', attrs: { href } }, { type: 'blink' }],
  });
  const given = {
    type: 'doc',
    content: [
      { type: 'script', content: [{ type: 'text', text: 'kept words' }] },
      { type: 'paragraph', attrs: { onclick: 'x' }, content: [link('javascript:alert(1)')] },
      { type: 'picture', attrs: { id: '../x' } },
      { type: 'heading', attrs: { level: 9 }, content: [link('https://a.b')] },
      { type: 'bulletList', content: [{ type: 'listItem' }] },
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [{ type: 'tableCell' }, { type: 'tableCell' }] },
          { type: 'tableRow', content: [{ type: 'tableCell' }] },
        ],
      },
    ],
  };
  const { content } = cleaned(given);
  expect(content!.slice(0, 3)).toEqual([
    { type: 'paragraph', content: [{ type: 'text', text: 'kept words' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'x' }] },
    {
      type: 'heading',
      attrs: { level: 4 },
      content: [
        { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'https://a.b' } }] },
      ],
    },
  ]);
  expect(content![4]!.content![1]!.content).toHaveLength(2);
  expect(cleaned('nonsense')).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  expect(fromMarkdown('![x](https://spy.example/x.png)')).toEqual({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
  });
});
