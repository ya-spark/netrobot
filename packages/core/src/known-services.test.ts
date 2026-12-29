import { knownServices } from '@netro-gateway/core';
import type { PluginPackage } from '@netro-runtime/core';
import { expect, test } from 'vitest';
import { originals } from './originals.js';

const bundled = (await originals()).filter((item): item is PluginPackage => 'manifest' in item);

test.each(knownServices)('$name is the same here as in Netro Gateway', (service) => {
  const { manifest } = bundled.find((item) => item.manifest.id === service.id)!;
  const { name, description, signIn, tools, entry } = manifest;
  expect({ name, description, signIn, tools }).toEqual({
    name: service.name,
    description: service.description,
    signIn: service.signIn,
    tools: service.tools,
  });
  expect(service.server).toMatchObject((entry as { mcp: object }).mcp);
});
