import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bringOldPlugins, dataFolder, readPackages } from '@netrobot/core';
import { afterEach, beforeEach, expect, test } from 'vitest';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-'));
});
afterEach(() => rm(root, { recursive: true }));

const old = {
  id: 'notes',
  type: 'tools',
  name: 'Notes',
  description: 'node notes.js',
  author: { name: 'You' },
  version: '1.0.0',
  netrobot: '>=0.0.0',
  interface: 1,
  entry: { mcp: { command: 'node', args: ['notes.js'] } },
  permissions: { commands: ['node'] },
  dataVersion: 1,
};

test('plugins and servers added before the new names still work', async () => {
  const folder = dataFolder(root);
  const add = async (path: string, manifest: object) => {
    const at = join(folder.plugins, path);
    await mkdir(at, { recursive: true });
    await writeFile(join(at, 'netrobot.plugin.json'), JSON.stringify(manifest));
    await writeFile(join(at, 'index.js'), 'export default {}');
  };
  await add('tools/notes', old);
  const code = { ...old, entry: './index.js', permissions: { use: ['models', 'runtime'] } };
  await add('automation/mine', { ...code, id: 'mine', type: 'automation' });
  await add('runtime/other', { ...code, id: 'other', type: 'runtime', permissions: {} });

  await bringOldPlugins(folder);
  const found = await readPackages(folder.plugins, { bundled: false });
  expect(found.map((item) => ('manifest' in item ? item.manifest : item.problems))).toMatchObject([
    { id: 'other', type: 'framework' },
    { id: 'notes', type: 'tools', entry: old.entry },
    { id: 'mine', permissions: { use: ['models', 'framework'] } },
  ]);

  // What was there stays for an earlier version, and nothing is done twice.
  const at = join(folder.plugins, 'tools', 'notes');
  expect(JSON.parse(await readFile(join(at, 'netrobot.plugin.json'), 'utf8'))).toEqual(old);
  await writeFile(join(at, 'netro.plugin.json'), JSON.stringify({ changed: true }));
  await bringOldPlugins(folder);
  expect(await readFile(join(at, 'netro.plugin.json'), 'utf8')).toContain('changed');
});
