// Installs, builds and starts NetroBot. Uses only what comes with Node.js,
// because it runs before anything is installed.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  console.error(`NetroBot needs Node.js 24 or later. This is ${process.versions.node}.`);
  process.exit(1);
}

function npm(...args) {
  const { status } = spawnSync('npm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (status !== 0) process.exit(status ?? 1);
}

if (!existsSync(new URL('../node_modules', import.meta.url))) npm('ci');
npm('run', 'build');
// `npm start` can also run another command, such as `npm start -- recovery-code`.
if (!/^[a-z]/.test(process.argv[2] ?? '')) process.argv.splice(2, 0, 'start');
await import(new URL('../apps/cli/dist/index.js', import.meta.url).href);
