import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import rule, { netrobotFiles } from './runtime-line.js';

RuleTester.describe = describe;
RuleTester.it = it;

const at = (path) => join(process.cwd(), ...path.split('/'));
const jobs = at('packages/core/src/services/jobs.ts');
const tips = at('packages/core/src/services/tips.ts');
const errors = [{ messageId: 'netrobot' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('runtime-line', rule, {
  valid: [
    { filename: jobs, code: "import { Trails } from './trails.js'" },
    { filename: jobs, code: "import type { Job } from '@netrobot/contracts'" },
    { filename: tips, code: "import type { Jobs } from './jobs.js'" },
    { filename: tips, code: "import type { Tip } from '@netrobot/contracts/api'" },
    {
      filename: at('packages/core/src/chat.test.ts'),
      code: "import { NetroBot } from './netrobot.js'",
    },
    {
      filename: at('plugins/channels/telegram/src/index.ts'),
      code: "import type { Sender } from '@netrobot/contracts/api'",
    },
  ],
  invalid: [
    { filename: jobs, code: "import type { Scheduler } from './scheduler.js'", errors },
    { filename: jobs, code: "import type { Tip } from '@netrobot/contracts/api'", errors },
    { filename: jobs, code: "const a = await import('../netrobot.js')", errors },
    {
      filename: at('packages/core/src/replacer.ts'),
      code: "export * from './documents/places.js'",
      errors,
    },
    {
      filename: at('packages/contracts/src/views.ts'),
      code: "import type { Tip } from './api.js'",
      errors,
    },
    {
      filename: at('plugins/framework/langgraph/src/index.ts'),
      code: "type A = import('@netrobot/core').NetroBot",
      errors,
    },
  ],
});

it('lists only files that are there', () => {
  expect(netrobotFiles.filter((file) => !existsSync(at(file)))).toEqual([]);
});
