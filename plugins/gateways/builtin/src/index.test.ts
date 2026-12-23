import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { test } from 'vitest';
import gateways from './index.js';

for (const { name, run } of pluginChecks('gateways', { plugin: () => gateways })) {
  test(name, run);
}
