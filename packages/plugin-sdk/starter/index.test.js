import { readFile } from 'node:fs/promises';
import { checkManifest } from '@netrobot/plugin-sdk';
import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { expect, test } from 'vitest';
import plugin from './index.js';

test('the manifest is right', async () => {
  const text = await readFile(new URL('./netrobot.plugin.json', import.meta.url), 'utf8');
  expect(checkManifest(JSON.parse(text))).toMatchObject({ ok: true });
});

for (const { name, run } of pluginChecks('memory', { plugin: () => plugin })) test(name, run);
