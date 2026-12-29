import type { Trail as TrailInfo } from '@netro-runtime/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Trail } from './Trail.js';

const trail: TrailInfo = {
  steps: [
    { type: 'thinking', text: 'Private thoughts.' },
    { type: 'tool', id: '1', action: 'x.web.search_web', about: 'cats', state: 'done' },
    { type: 'tool', id: '2', action: 'x.shop.order_item', state: 'failed', problem: 'Closed.' },
  ],
  ms: 12_000,
};

it('shows the tools at work, and the thinking only when opened', () => {
  const page = renderToStaticMarkup(<Trail trail={trail} since={Date.now()} />);
  expect(page).toContain('Thinking… 12s');
  expect(page).toContain('Searched the web');
  expect(page).toContain('cats');
  expect(page).toContain('Used order item (did not work)');
  expect(page).toContain('Closed.');
  expect(page).not.toContain('Private thoughts.');
});

it('is one line once the answer is there, and nothing if there were no steps', () => {
  const page = renderToStaticMarkup(<Trail trail={trail} />);
  expect(page).toContain('Thought for 12s');
  expect(page).toContain('2 steps');
  expect(page).not.toContain('Searched the web');
  expect(renderToStaticMarkup(<Trail trail={{ steps: [], ms: 9000 }} />)).toBe('');
});
