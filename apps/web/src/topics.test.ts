import { expect, test } from 'vitest';
import { isIn, treeOf } from './topics.js';

test('topics are in order, each with those inside it, also those that only hold others', () => {
  const items = [
    { group: 'Clients / Acme / Billing' },
    { group: 'clients/acme' },
    { group: 'Home' },
    {},
  ];
  expect(treeOf(['Clients / Zed', 'Art'], items)).toEqual([
    { path: 'Art', name: 'Art', depth: 0, count: 0 },
    { path: 'Clients', name: 'Clients', depth: 0, count: 2 },
    { path: 'Clients / Acme', name: 'Acme', depth: 1, count: 2 },
    { path: 'Clients / Acme / Billing', name: 'Billing', depth: 2, count: 1 },
    { path: 'Clients / Zed', name: 'Zed', depth: 1, count: 0 },
    { path: 'Home', name: 'Home', depth: 0, count: 1 },
  ]);
  expect(isIn('Clients / Acme', 'clients')).toBe(true);
  expect(isIn('Clientele', 'Clients')).toBe(false);
  expect(isIn(undefined, '')).toBe(true);
});
