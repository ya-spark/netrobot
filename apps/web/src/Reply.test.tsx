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
    '<script>alert(1)</script> ![x](https://example.com/?secret) [go](javascript:alert(1))',
  );
  expect(page).not.toContain('<script');
  expect(page).not.toContain('<img');
  expect(page).not.toContain('javascript:');
});
