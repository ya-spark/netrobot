import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { test } from 'vitest';
import safety from './index.js';

for (const { name, run } of pluginChecks('safety', { plugin: () => safety })) {
  test(name, run);
}
