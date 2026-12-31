import type { Slide } from '@netrobot/api';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, test, vi } from 'vitest';
import { moved, withLayout } from './Slides.js';
import { SlideView, ticksFor } from './SlideView.js';

beforeAll(() => {
  vi.stubGlobal('location', { pathname: '/netrobot/' });
});

const slide = (part: Partial<Slide> = {}): Slide => ({
  id: 'a',
  layout: 'text',
  title: 'T',
  text: '',
  notes: '',
  ...part,
});

test('slides change places, and stay where there is no other place', () => {
  const all = ['a', 'b', 'c'].map((id) => slide({ id }));
  const ids = (slides: Slide[]) => slides.map(({ id }) => id).join('');
  expect(ids(moved(all, 0, 2))).toBe('bca');
  expect(ids(moved(all, 2, 0))).toBe('cab');
  expect(moved(all, 0, -1)).toBe(all);
});

test('a layout has something to fill in, and keeps what was there', () => {
  const chart = withLayout(slide({ text: 'x' }), 'chart');
  expect(chart).toMatchObject({ layout: 'chart', text: 'x', chart: { labels: ['A', 'B', 'C'] } });
  expect(withLayout(withLayout(chart, 'table'), 'chart').chart).toBe(chart.chart);
});

test('the steps beside a chart are round numbers around all values', () => {
  expect(ticksFor([1, 2.5, 9])).toEqual([0, 2, 4, 6, 8, 10]);
  expect(ticksFor([-3, 4])).toEqual([-4, -2, 0, 2, 4]);
  expect(ticksFor([0])).toEqual([0, 1]);
});

test('every kind of slide is drawn', () => {
  const show = (part: Partial<Slide>) =>
    renderToStaticMarkup(
      <SlideView artefactId="1" deck={{ theme: 'plain' }} slide={slide(part)} />,
    );
  expect(show({ text: '- **Go** now' })).toContain('<b>Go</b> now');
  expect(show({ layout: 'picture', picture: { id: 'p', alt: 'Us' } })).toContain(
    'src="/netrobot/api/artefacts/1/pictures/p"',
  );
  const series = [{ name: 'North', values: [1, 2] }];
  for (const type of ['bar', 'line', 'pie'] as const) {
    const html = show({ layout: 'chart', chart: { type, labels: ['Q1', 'Q2'], series } });
    expect(html).toContain('Q2: 2');
    expect(html).not.toContain('NaN');
  }
});
