import type { Deck, Slide } from '@netrobot/api';
import { expect, test } from 'vitest';
import { cleanDeck } from './deck.js';
import { editsIn, withEdits } from './edits.js';
import { fromMarkdown, toMarkdown } from './markdown.js';

const deck = cleanDeck({
  slides: [
    { id: 'a', layout: 'title', title: 'One', notes: 'Say hello' },
    { id: 'b', layout: 'text', title: 'Two', text: 'Old' },
  ],
});
const titles = (content: unknown) => (content as Deck).slides.map(({ title }) => title);

test('a passage that is not there, or is there twice, is left out', () => {
  const content = fromMarkdown('One one.\n\nTwo.');
  const answer =
    '<old>Two.</old><new>Three.</new> <old>gone</old><new>x</new> <old>ne</old><new>x</new>';
  const { edits, missed } = editsIn('document', content, answer);
  expect({ edits, missed }).toEqual({ edits: [{ old: 'Two.', new: 'Three.' }], missed: 2 });
  const next = withEdits('document', content, edits)!;
  expect(toMarkdown(next as never)).toBe('One one.\n\nThree.');
  expect(withEdits('document', next, edits)).toBeUndefined();
});

test('a slide is changed where the agent changed it, and not where the person did since', () => {
  const { edits, missed } = editsIn(
    'slides',
    deck,
    `<slide number="2">{"layout":"text","title":"Two","text":"New"}</slide>
<add after="0">{"layout":"text","title":"First"}</add><slide number="9">{}</slide>`,
  );
  expect(missed).toBe(1);
  const change = (part: Partial<Slide>): Deck => ({
    ...deck,
    slides: [deck.slides[0]!, { ...deck.slides[1]!, ...part }],
  });
  const next = withEdits('slides', change({ title: 'Mine' }), edits) as Deck;
  expect(titles(next)).toEqual(['First', 'One', 'Mine']);
  expect(next.slides[2]!.text).toBe('New');
  expect(withEdits('slides', change({ text: 'Mine' }), edits)).toBeUndefined();
});

test('a slide that was changed since is not taken out', () => {
  const { edits } = editsIn('slides', deck, '<remove number="1"></remove>');
  expect(titles(withEdits('slides', deck, edits))).toEqual(['Two']);
  const [first, second] = deck.slides;
  const changed = { ...deck, slides: [{ ...first!, title: 'x' }, second!] };
  expect(withEdits('slides', changed, edits)).toBeUndefined();
});
