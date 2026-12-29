import { expect, test } from 'vitest';
import { checkManifest } from './index.js';

const good = {
  id: 'memory-simple',
  type: 'memory',
  name: 'Simple memory',
  description: 'Finds memories by the words in them.',
  author: { name: 'Sam', url: 'https://example.com' },
  version: '1.2.0',
  runtime: '>=1.2 <3',
  interface: 1,
  entry: './index.js',
  permissions: { use: ['models'], network: ['api.example.com'] },
  dataVersion: 1,
};

test('accepts a plugin and an MCP server', () => {
  expect(checkManifest(good)).toEqual({ ok: true, manifest: good });
  for (const mcp of [{ command: 'npx', args: ['weather'] }, { url: 'https://example.com/mcp' }]) {
    expect(checkManifest({ ...good, type: 'tools', entry: { mcp } })).toMatchObject({ ok: true });
  }
});

test.each([
  [{ id: 'My Plugin' }, '"id": can use only small letters, numbers and single dashes'],
  [{ type: 'storage' }, '"type": Invalid option'],
  [{ name: ' ' }, '"name": cannot be empty'],
  [{ version: 'one' }, '"version": must be a version such as "1.0.0"'],
  [{ runtime: 'newest' }, '"runtime": must say which versions of the runtime it works with'],
  [{ entry: '../other/index.js' }, '"entry": cannot leave the package folder'],
  [{ entry: '/etc/passwd' }, '"entry": must be a path inside the package'],
  [{ entry: { mcp: { command: 'x' } } }, '"entry": can be an MCP server only for a plugin of type'],
  [{ type: 'tools' }, '"entry": must be an MCP server, because the type is "tools"'],
  [{ permissions: { network: ['https://a.com'] } }, '"permissions.network.0": must be a host name'],
  [{ permissions: { root: true } }, '"permissions" has something unknown: "root"'],
  [{ colour: 'red' }, 'The manifest has something unknown: "colour"'],
  [{ dataVersion: 0 }, '"dataVersion": '],
])('explains what is wrong with %j', (change, message) => {
  const result = checkManifest({ ...good, ...change });
  expect(result).toMatchObject({ ok: false, problems: [expect.stringContaining(message)] });
});

test('lists every problem at once', () => {
  const result = checkManifest({ id: 'x' });
  expect(result.ok ? [] : result.problems.length).toBeGreaterThan(8);
  expect(checkManifest('hello')).toMatchObject({ ok: false });
});
