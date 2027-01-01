import type { ArtefactRow } from '@netrobot/api';
import { expect, test } from 'vitest';
import { fitting, since } from './Artefacts.js';
import { findPlace, headingsIn } from './writing-parts.js';

const row = (name: string, folder = '', preview = ''): ArtefactRow => ({
  id: name,
  kind: 'document',
  name,
  folder,
  revision: 1,
  changedAt: '',
  changedBy: 'You',
  preview,
  isTemplate: false,
});

test('the list finds by name, text and folder', () => {
  const all = [row('Offer', 'Work', 'For Acme'), row('Letter', '', 'Dear Sam')];
  const names = (typed: string, folder?: string) => fitting(all, typed, folder).map((o) => o.name);
  expect(names('')).toEqual(['Offer', 'Letter']);
  expect(names('acme off')).toEqual(['Offer']);
  expect(names('', 'Work')).toEqual(['Offer']);
  expect(names('sam', 'Work')).toEqual([]);
  expect(fitting(all, '', undefined, 'slides')).toEqual([]);
});

test('how long ago it was is said in words', () => {
  const now = Date.parse('2027-01-10T12:00:00Z');
  expect(since('2027-01-10T11:59:50Z', now)).toBe('just now');
  expect(since('2027-01-10T11:55:00Z', now)).toBe('5 minutes ago');
  expect(since('2027-01-10T09:00:00Z', now)).toBe('3 hours ago');
  expect(since('2027-01-09T12:00:00Z', now)).toBe('yesterday');
});

test('the contents are the headings with words in them', () => {
  const heading = (level: number, text?: string) => ({
    type: 'heading',
    attrs: { level },
    ...(text && { content: [{ type: 'text', text }] }),
  });
  expect(
    headingsIn({ content: [heading(1, 'A'), { type: 'paragraph' }, heading(2), heading(3, 'B')] }),
  ).toEqual([
    { text: 'A', level: 1, at: 0 },
    { text: 'B', level: 3, at: 3 },
  ]);
});

test('a comment finds its words again, also when they moved or are there twice', () => {
  const letters = (text: string) => ({ text, at: [...text].map((_, n) => n + 10) });
  const place = { quote: 'May', before: 'We end in ' };
  expect(findPlace(letters('We start in May.\nWe end in May.'), place)).toEqual({
    from: 37,
    to: 40,
  });
  expect(findPlace(letters('May'), place)).toEqual({ from: 10, to: 13 });
  expect(findPlace(letters('June'), place)).toBeUndefined();
  expect(findPlace(letters('June'), {})).toBeUndefined();
});
