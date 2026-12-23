import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Reply } from './Reply.js';

const show = (text: string) => renderToStaticMarkup(<Reply text={text} />);

it('lays out what an agent wrote', () => {
  const page = show('1. **Monday:** rest\n\n| a | b |\n| - | - |\n| 1 | 2 |');
  expect(page).toContain('<li><strong>Monday:</strong> rest</li>');
  expect(page).toContain('<td>1</td>');
});

it('never runs or loads anything an agent wrote', () => {
  const page = show(
    '<script>alert(1)</script>\n\n![x](https://example.com/?secret)\n\n[go](javascript:alert(1))',
  );
  expect(page).not.toContain('<script');
  expect(page).not.toContain('example.com');
  expect(page).toContain('>go</a>');
  expect(page).not.toContain('javascript:');
});

it('names the language of code, colours it, and offers to copy it', () => {
  const page = show('```js\nconst a = 1;\n```\n\nUse `a`.');
  expect(page).toContain('<span>js</span>');
  expect(page).toContain('hljs-keyword');
  expect(page.match(/aria-label="Copy"/g)).toHaveLength(1);
  // Not a guess, which is often wrong.
  expect(show('```\nconst a = 1;\n```')).not.toContain('hljs-keyword');
});
