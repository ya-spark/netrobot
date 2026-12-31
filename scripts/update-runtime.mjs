// Brings in another version of the runtime that runs the agents.
//
//   node scripts/update-runtime.mjs <folder of netro-runtime> [<folder of the sign-in package>]
//
// It builds the packages there, and puts them in vendor/ and the lock file here.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = join(root, 'vendor');
if (!process.argv[2]) throw new Error('Say where netro-runtime is.');
const from = resolve(process.argv[2]);
const signIn = process.argv[3] && resolve(process.argv[3]);

const npm = (cwd, ...words) =>
  execFileSync('npm', words, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const save = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

npm(from, 'run', 'build');
// The sign-in does not come from the runtime. It stays as it is, unless a new one is given.
for (const file of await readdir(vendor)) {
  if (signIn || !file.startsWith('netro-auth-')) await rm(join(vendor, file));
}
npm(from, 'run', 'packages', '--', vendor);
if (signIn) npm(signIn, 'pack', '--pack-destination', vendor);

const lockPath = join(root, 'package-lock.json');
const lock = await json(lockPath);
const versions = {};
const files = {};
for (const file of (await readdir(vendor)).sort()) {
  const words = ['-xzOf', file, 'package/package.json'];
  const own = JSON.parse(execFileSync('tar', words, { cwd: vendor, encoding: 'utf8' }));
  versions[own.name] = own.version;
  files[own.name] = `file:vendor/${file}`;
  const hash = createHash('sha512').update(await readFile(join(vendor, file)));
  const { version, license, dependencies, engines, peerDependencies, peerDependenciesMeta } = own;
  lock.packages[`node_modules/${own.name}`] = {
    version,
    resolved: files[own.name],
    integrity: `sha512-${hash.digest('base64')}`,
    ...(license && { license }),
    ...(dependencies && { dependencies }),
    ...(engines && { engines }),
    ...(peerDependencies && { peerDependencies }),
    ...(peerDependenciesMeta && { peerDependenciesMeta }),
  };
}

for (const path of Object.keys(lock.packages)) {
  const name = path.replace('node_modules/', '');
  if (/^node_modules\/@netro-runtime\/[^/]+$/.test(path) && !files[name])
    delete lock.packages[path];
  if (path.includes('node_modules/')) continue;
  const own = await json(join(root, path, 'package.json'));
  for (const kind of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(own[kind] ?? {})) {
      if (!name.startsWith('@netro-runtime/')) continue;
      if (!files[name]) throw new Error(`${path || 'The root'} uses ${name}, which is gone.`);
      own[kind][name] = path ? versions[name] : files[name];
    }
  }
  if (!path) own.dependencies = { ...own.dependencies, ...files };
  await save(join(root, path, 'package.json'), own);
}
await save(lockPath, lock);
// npm keeps what is installed if the version is the same, even if the file is not.
for (const scope of ['@netro-runtime', '@netro-gateway', '@netro-auth']) {
  await rm(join(root, 'node_modules', scope), { recursive: true, force: true });
}
await rm(join(root, 'node_modules/.package-lock.json'), { force: true });
npm(root, 'install');

// npm leaves out which C library a package is for, and Linux would then install both.
const made = await json(lockPath);
for (const [path, item] of Object.entries(made.packages)) {
  const { libc, version } = lock.packages[path] ?? {};
  if (!libc || item.libc || item.version !== version) continue;
  const parts = Object.entries(item);
  parts.splice(parts.findIndex(([key]) => key === 'cpu') + 1, 0, ['libc', libc]);
  made.packages[path] = Object.fromEntries(parts);
}
await save(lockPath, made);
