import { pluginChecks } from '@netro-runtime/plugin-sdk/testing';
import { test } from 'vitest';
import schedules from './index.js';

for (const { name, run } of pluginChecks('automation', { plugin: () => schedules })) {
  test(name, run);
}
