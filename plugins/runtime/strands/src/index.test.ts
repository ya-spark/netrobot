import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { describe, test } from 'vitest';
import { strands } from './index.js';

describe('every runtime must', () => {
  for (const { name, run } of pluginChecks('runtime', { plugin: strands })) {
    test(name, run);
  }
});
