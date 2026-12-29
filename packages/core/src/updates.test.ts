import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type DataFolder, dataFolder, NetroBot, type PluginPackage } from '@netrobot/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let base: string;
let folder: DataFolder;
let versions: string;
let netrobot: NetroBot;
let archive: Buffer;
let sum: string;

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });

/** An added tool server, which starts only when it is used. */
const added = (id: string, runtime: string): PluginPackage => ({
  manifest: {
    id,
    type: 'tools',
    name: id,
    description: 'For tests',
    author: { name: 'Sam' },
    version: '1.0.0',
    runtime,
    interface: 1,
    entry: { mcp: { command: 'node' } },
    permissions: {},
    dataVersion: 1,
  },
  folder: '.',
  bundled: false,
});

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'netrobot-'));
  folder = dataFolder(join(base, 'data'));
  versions = join(base, 'versions');
  await mkdir(join(base, 'made', 'netrobot'), { recursive: true });
  await writeFile(join(base, 'made', 'netrobot', 'migrations.json'), '["0001-secrets"]');
  execFileSync('tar', ['-czf', join(base, 'new.tar.gz'), '-C', join(base, 'made'), 'netrobot']);
  archive = await readFile(join(base, 'new.tar.gz'));
  sum = createHash('sha256').update(archive).digest('hex');
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('https://api.github.com')) {
      const asset = (name: string) => ({ name, browser_download_url: `https://x/${name}` });
      const assets = [
        asset('netrobot-linux-x64.tar.gz'),
        asset('SHA256SUMS'),
        asset('RUNTIME_VERSION'),
      ];
      return Response.json([
        { tag_name: 'v2.0.0', prerelease: false, draft: false, assets },
        { tag_name: 'v3.0.0-beta.1', prerelease: true, draft: false, assets },
      ]);
    }
    if (url.endsWith('RUNTIME_VERSION')) return new Response('2.1.0\n');
    if (url.endsWith('SHA256SUMS')) return new Response(`${sum}  netrobot-linux-x64.tar.gz\n`);
    return new Response(new Uint8Array(archive));
  });
  netrobot = await NetroBot.start({
    folder,
    packages: [added('old', '<2'), added('new', '>=0')],
    version: '1.0.0',
    installed: { versions, platform: 'linux-x64' },
  });
});
afterEach(async () => {
  await netrobot.stop();
  vi.unstubAllGlobals();
  await rm(base, { recursive: true, maxRetries: 5 });
});

test('offers the newest of the chosen channel, and nothing when told not to look', async () => {
  // Of the two added plugins, one does not work with the runtime in it.
  expect(await netrobot.updates.state(person())).toMatchObject({ newer: '2.0.0', breaks: ['old'] });
  await netrobot.updates.set(person(), { check: true, channel: 'beta' });
  expect((await netrobot.updates.state(person())).newer).toBe('3.0.0-beta.1');
  await netrobot.updates.set(person(), { check: false, channel: 'stable' });
  expect((await netrobot.updates.state(person())).newer).toBeUndefined();
});

test('installs only what matches, after a backup, and goes back', async () => {
  const right = sum;
  sum = '0'.repeat(64);
  await expect(netrobot.updates.install(person(), '2.0.0', true)).rejects.toThrow('does not match');
  sum = right;
  await netrobot.updates.install(person(), '2.0.0', true);
  const current = JSON.parse(await readFile(join(versions, 'current.json'), 'utf8')) as {
    backup: string;
  };
  expect(current).toMatchObject({ version: '2.0.0', previous: '1.0.0' });
  expect((await readFile(current.backup)).length).toBeGreaterThan(0);
  expect((await netrobot.updates.state(person())).restart).toBe(true);
});

test('a new version that does not start gives way to the old one', async () => {
  // Stands in for two installed versions: the old one works, the new one does not.
  const home = join(base, 'app');
  const program = async (at: string, code: string) => {
    await mkdir(join(at, 'apps', 'cli', 'dist'), { recursive: true });
    await writeFile(join(at, 'package.json'), '{"type":"module"}');
    await writeFile(join(at, 'apps', 'cli', 'dist', 'index.js'), code);
  };
  await cp(
    fileURLToPath(new URL('../../../installer/launch.mjs', import.meta.url)),
    join(base, 'l'),
  );
  await mkdir(home, { recursive: true });
  await cp(join(base, 'l'), join(home, 'launch.mjs'));
  await program(home, 'console.log(`old ${process.argv[2]}`);');
  await program(join(versions, '2.0.0'), 'process.exit(1);');
  await mkdir(versions, { recursive: true });
  const pointer = { version: '2.0.0', previous: '1.0.0', backup: 'b.zip' };
  await writeFile(join(versions, 'current.json'), JSON.stringify(pointer));
  const run = spawnSync(process.execPath, [join(home, 'launch.mjs'), 'start'], {
    env: { ...process.env, NETROBOT_VERSIONS: versions },
    encoding: 'utf8',
  });
  expect(run.stdout).toContain('old restore');
  expect(run.stdout).toContain('old start');
  expect(JSON.parse(await readFile(join(versions, 'current.json'), 'utf8'))).toEqual({
    version: '1.0.0',
  });
});
