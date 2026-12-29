import { otherGateways } from '@netro-runtime/core';
import { expect, it } from 'vitest';
import { guideFor } from './Guide.js';

interface Manifest {
  id: string;
  settings?: { properties?: Record<string, { writeOnly?: boolean; help?: string }> };
  signIn?: Record<string, { setupUrl?: string }>;
}

const manifests = Object.values({
  ...import.meta.glob<Manifest>('../../../plugins/*/*/netro.plugin.json', {
    eager: true,
    import: 'default',
  }),
  ...import.meta.glob<Manifest>('../../../node_modules/@netro-runtime/plugin-*/netro.plugin.json', {
    eager: true,
    import: 'default',
  }),
});

const needsKey = manifests.filter(
  ({ settings, signIn }) =>
    signIn || Object.values(settings?.properties ?? {}).some(({ writeOnly }) => writeOnly),
);

it('has a guide for every plugin that needs a key or an account', () => {
  const ids = needsKey.map(({ id }) => id);
  expect(ids).toEqual(expect.arrayContaining(['bedrock', 'claude', 'gmail', 'github', 'slack']));
  expect(ids.filter((id) => !guideFor(id))).toEqual([]);
  expect(guideFor('ollama')).toContain('ollama pull');
  expect(guideFor('schedules')).toBeUndefined();
});

it('opens the same Google page as the plugins do', () => {
  const pages = needsKey.flatMap(({ signIn }) => signIn?.oauth?.setupUrl ?? []);
  expect(pages.length).toBeGreaterThan(0);
  for (const page of pages) expect(guideFor('gmail')).toContain(`](${page})`);
});

it('has a guide for every gateway of someone else', () => {
  expect(otherGateways.filter(({ id }) => !guideFor(id))).toEqual([]);
});
