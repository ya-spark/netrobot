import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { describe, test } from 'vitest';
import { langgraph } from './index.js';

describe('every framework must', () => {
  for (const { name, run } of pluginChecks('framework', { plugin: langgraph })) {
    test(name, run);
  }
});
