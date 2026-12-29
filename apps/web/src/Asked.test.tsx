import { expect, it } from 'vitest';
import { rowsOf, startOf, valuesOf } from './Asked.js';

it('turns what a service asks into fields, and back into values', () => {
  const rows = rowsOf({
    type: 'object',
    properties: {
      calendar: {
        type: 'string',
        title: 'Calendar',
        enum: ['h', 'w'],
        enumNames: ['Home', 'Work'],
      },
      colour: { type: 'string', oneOf: [{ const: '#f00', title: 'Red' }] },
      guests: { type: 'integer', default: 2 },
      tell: { type: 'boolean', default: true },
      days: { type: 'array', items: { enum: ['mon', 'tue'] } },
      note: { type: 'string' },
    },
    required: ['calendar'],
  });
  expect(rows[0]).toMatchObject({
    label: 'Calendar',
    required: true,
    choices: [
      { value: 'h', label: 'Home' },
      { value: 'w', label: 'Work' },
    ],
  });
  expect(rows[1]!.choices).toEqual([{ value: '#f00', label: 'Red' }]);
  const typed = { ...startOf(rows), calendar: 'w', days: ['mon'] };
  expect(valuesOf(rows, typed)).toEqual({
    calendar: 'w',
    guests: 2,
    tell: true,
    days: ['mon'],
  });
  expect(rowsOf({ type: 'object', properties: {} })).toEqual([]);
});
