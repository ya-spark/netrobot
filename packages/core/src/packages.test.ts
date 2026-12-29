import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readPackage, readPackages } from './runtime-index.js';

const good = {
  id: 'simple',
  type: 'memory',
  name: 'Simple',
  description: 'For tests',
  author: { name: 'Sam' },
  version: '1.0.0',
  runtime: '>=1.0.0 <2',
  interface: 1,
  entry: './runtime-index.js',
  permissions: {},
  dataVersion: 1,
};
let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-'));
  folder = join(root, 'memory', 'simple');
  await mkdir(folder, { recursive: true });
  // Reading must never run this.
  await writeFile(join(folder, 'index.js'), 'process.exit(1)');
});
afterEach(() => rm(root, { recursive: true }));

const write = (content: object | string) =>
  writeFile(
    join(folder, 'netro.plugin.json'),
    typeof content === 'string' ? content : JSON.stringify(content),
  );
const read = (version = '1.4.0') => readPackage(folder, { bundled: false, version });

test('reads a plugin without running it', async () => {
  await write(good);
  expect(await read()).toEqual({ manifest: good, folder, bundled: false });
  expect(await readPackages(root, { bundled: true, version: '1.4.0' })).toHaveLength(1);
});

test.each([
  ['{', 'netro.plugin.json is not valid JSON.'],
  [{ ...good, id: 'No' }, '"id": can use only'],
  [{ ...good, runtime: '>=2' }, 'Simple works with version >=2 of the runtime, and this is 1.4.0.'],
  [{ ...good, interface: 2 }, 'Simple uses version 2 of the plugin interface'],
  [{ ...good, entry: './missing.js' }, './missing.js does not exist.'],
])('refuses %j', async (content, problem) => {
  await write(content);
  expect(await read()).toEqual({ folder, problems: [expect.stringContaining(problem)] });
});

test('refuses a folder with no manifest, or in the wrong place', async () => {
  expect(await read()).toMatchObject({ problems: ['netro.plugin.json cannot be read.'] });
  await write({ ...good, type: 'safety' });
  expect(await readPackages(root, { bundled: false, version: '1.4.0' })).toMatchObject([
    { problems: ['It is a plugin of type "safety" in the "memory" folder.'] },
  ]);
});

test('refuses an entry that is a link to somewhere else', async (context) => {
  await writeFile(join(root, 'outside.js'), '');
  try {
    await symlink(join(root, 'outside.js'), join(folder, 'link.js'));
  } catch {
    return context.skip(); // Windows may not allow links.
  }
  await write({ ...good, entry: './link.js' });
  expect(await read()).toMatchObject({ problems: ['./link.js is outside the package.'] });
});
