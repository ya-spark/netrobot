import type { WorkflowStep } from '@netrobot/api';
import { expect, test } from 'vitest';
import {
  connect,
  drawn,
  fresh,
  insert,
  layout,
  loose,
  places,
  fixed,
  remove,
  settled,
} from './flow.js';

const ask = (id: string, text = id): WorkflowStep => ({ type: 'approval', id, text });
const ids = (steps: { id: string }[]) => steps.map(({ id }) => id).join(' ');
/** One, then a choice between two and three, which both go on to four. */
const forked = drawn([
  ask('one'),
  { ...fresh('if', 'me'), id: 'if', yes: 'two', no: 'three' } as WorkflowStep,
  { ...ask('two'), next: 'four' },
  ask('three'),
  ask('four', 'From {{3}} and {{4}}'),
]);

test('a workflow that is a list opens as a straight chart', () => {
  const steps = drawn([ask('a'), { type: 'approval', text: 'b' }, ask('c')]);
  expect(steps.map(({ next }) => next)).toEqual([steps[1]!.id, 'c', 'end']);
  const place = layout(steps);
  expect(new Set([...place.values()].map(({ x }) => x)).size).toBe(1);
});

test('two ways lie beside each other, and come together again', () => {
  const place = layout(forked);
  expect(place.get('two')!.y).toBe(place.get('three')!.y);
  expect(place.get('three')!.x - place.get('two')!.x).toBeGreaterThan(240);
  expect(place.get('four')!.x).toBeCloseTo(place.get('one')!.x);
});

test('the result of a step stays that of the same step when others come and go', () => {
  const more = insert(forked, { ...ask('new'), id: 'new' } as never, { from: 'one', side: 'next' });
  expect(ids(more)).toBe('one new if two three four');
  expect(more.at(-1)).toMatchObject({ text: 'From {{4}} and {{5}}' });
  const less = remove(more, 'two');
  expect(ids(less)).toBe('one new if three four');
  expect(less[2]).toMatchObject({ yes: 'four', no: 'three' });
  expect(less.at(-1)).toMatchObject({ text: 'From {{before}} and {{4}}' });
  expect(ids(remove(less, 'one'))).toBe('new if three four');
});

test('a line never leads back, and a step that lost its line is found', () => {
  expect(connect(forked, 'four', 'next', 'one')).toBe(forked);
  const cut = connect(forked, 'if', 'no', 'four');
  expect(loose(cut)).toEqual(['three']);
  expect(ids(settled(cut, cut, 'if'))).toBe('if two four one three');
});

test('steps the person placed stay there, and make room for a new one', () => {
  const steps = fixed(drawn([ask('a'), ask('b')]));
  const more = insert(steps, { ...ask('new'), id: 'new' } as never, { from: 'a', side: 'next' });
  const [a, added, b] = more.map(({ at }) => at!.y);
  expect(added! - a!).toBe(b! - added!);
  expect(places([]).end.y).toBeGreaterThan(places([]).start.y);
});
