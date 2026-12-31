// Puts NetroBot and the Node.js it runs on into one folder that needs nothing installed.
// Run after `npm run build`. The folder is made at dist/netrobot.
import { spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'dist', 'netrobot');
const windows = process.platform === 'win32';

const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const folders = async (path) =>
  (await readdir(join(root, path), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${path}/${entry.name}`);

const workspaces = [...(await folders('apps')), ...(await folders('packages'))];
for (const type of await folders('plugins')) workspaces.push(...(await folders(type)));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const file of [
  'package.json',
  'package-lock.json',
  'LICENSE',
  'README.md',
  'vendor',
  'community',
]) {
  await cp(join(root, file), join(out, file), { recursive: true });
}
for (const workspace of workspaces) {
  for (const part of ['package.json', 'netro.plugin.json', 'dist']) {
    await cp(join(root, workspace, part), join(out, workspace, part), {
      recursive: true,
      filter: (path) => !/\.(test\.js|d\.ts|map)$/.test(path),
    }).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

// A release carries the version of its tag.
if (process.env.GITHUB_REF_TYPE === 'tag') {
  const path = join(out, 'apps', 'server', 'package.json');
  const own = await json(path);
  own.version = process.env.GITHUB_REF_NAME.replace(/^v/, '');
  await writeFile(path, JSON.stringify(own, null, 2));
}

const installed = spawnSync('npm', ['ci', '--omit=dev', '--ignore-scripts'], {
  cwd: out,
  stdio: 'inherit',
  shell: windows,
});
if (installed.status !== 0) process.exit(installed.status ?? 1);

// Links between our own packages do not survive being packed, so each becomes a small file
// that points to the package beside it.
const scope = join(out, 'node_modules', '@netrobot');
await rm(scope, { recursive: true, force: true });
for (const workspace of workspaces) {
  // A plugin that is only a description, such as a tool server's address, has no package.
  const own = await json(join(root, workspace, 'package.json')).catch(() => ({}));
  if (!own.exports || workspace.startsWith('plugins/')) continue;
  const at = join(out, 'node_modules', own.name);
  await mkdir(at, { recursive: true });
  const exports = typeof own.exports === 'string' ? { '.': own.exports } : own.exports;
  const stubs = {};
  for (const [name, target] of Object.entries(exports)) {
    const to = typeof target === 'string' ? target : (target.default ?? target.import);
    const file = name === '.' ? 'index.js' : `${name.slice(2)}.js`;
    const path = relative(dirname(join(at, file)), join(out, workspace, to)).replaceAll('\\', '/');
    const code = await readFile(join(out, workspace, to), 'utf8');
    const main = /export default|as default/.test(code)
      ? `export { default } from '${path}';\n`
      : '';
    await mkdir(dirname(join(at, file)), { recursive: true });
    await writeFile(join(at, file), `export * from '${path}';\n${main}`);
    stubs[name] = `./${file}`;
  }
  await writeFile(
    join(at, 'package.json'),
    JSON.stringify({ name: own.name, type: 'module', exports: stubs }),
  );
}

await mkdir(join(out, 'runtime'), { recursive: true });
await cp(process.execPath, join(out, 'runtime', windows ? 'node.exe' : 'node'));
await cp(
  join(root, 'installer', windows ? 'netrobot.cmd' : 'netrobot'),
  join(out, windows ? 'netrobot.cmd' : 'netrobot'),
);
if (!windows) await chmod(join(out, 'netrobot'), 0o755);
await cp(join(root, 'installer', 'launch.mjs'), join(out, 'launch.mjs'));
// Says which data this version understands, so that a newer one can convert back to it.
const { migrations: own } = await import(
  new URL('../packages/core/dist/product-data/migrations/index.js', import.meta.url).href
);
const { migrations } = await import('@netro-runtime/core');
const steps = Object.keys({ ...migrations, ...own });
await writeFile(join(out, 'migrations.json'), JSON.stringify(steps.sort()));
console.log(`Made ${out}`);
