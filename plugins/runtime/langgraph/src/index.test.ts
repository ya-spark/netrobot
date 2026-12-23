import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { describe, test } from 'vitest';
import { langgraph } from './index.js';

describe('every runtime must', () => {
  for (const { name, run } of pluginChecks('runtime', { plugin: langgraph })) {
    test(name, run);
  }
});
