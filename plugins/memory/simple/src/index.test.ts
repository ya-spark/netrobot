import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { test } from 'vitest';
import simple from './index.js';

for (const { name, run } of pluginChecks('memory', { plugin: () => simple })) test(name, run);
