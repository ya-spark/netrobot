import { join } from 'node:path';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';
import rule from './plugin-imports.js';

RuleTester.describe = describe;
RuleTester.it = it;

const at = (path) => join(process.cwd(), ...path.split('/'));
const simple = at('plugins/memory/simple/src/index.ts');
const core = at('apps/server/src/index.ts');

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('plugin-imports', rule, {
  valid: [
    { filename: simple, code: "import { a } from './store.js'" },
    { filename: simple, code: "import data from '../data.json'" },
    { filename: simple, code: "import type { Memory } from '@netro-runtime/contracts'" },
    { filename: simple, code: "import { test } from '@netro-runtime/plugin-sdk/testing'" },
    { filename: simple, code: "import { readFile } from 'node:fs/promises'" },
    { filename: core, code: "import { a } from './other.js'" },
  ],
  invalid: [
    {
      filename: simple,
      code: "import { a } from '../../default/src/index.js'",
      errors: [{ messageId: 'outside' }],
    },
    {
      filename: simple,
      code: "export * from '../../simple-two/src/index.js'",
      errors: [{ messageId: 'outside' }],
    },
    {
      filename: simple,
      code: "const a = await import('@netrobot/server')",
      errors: [{ messageId: 'package' }],
    },
    {
      filename: simple,
      code: "type A = import('@netro-runtime/plugin-memory-simple').A",
      errors: [{ messageId: 'package' }],
    },
    {
      filename: core,
      code: "import { a } from '../../../plugins/memory/simple/src/index.js'",
      errors: [{ messageId: 'core' }],
    },
  ],
});
