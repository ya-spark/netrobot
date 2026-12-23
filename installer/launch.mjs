// Starts the version of NetroBot that the owner chose. A new one that does not start gives way
// to the one before, with the data as it was before the update.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const home = fileURLToPath(new URL('.', import.meta.url));
const versions = process.env.NETROBOT_VERSIONS ?? join(homedir(), '.netrobot-app');
const pointer = join(versions, 'current.json');
const args = process.argv.slice(2);

const read = () => {
  try {
    return JSON.parse(readFileSync(pointer, 'utf8'));
  } catch {
    return {};
  }
};
const program = (version) => {
  const found = version && join(versions, version, 'apps', 'cli', 'dist', 'index.js');
  return found && existsSync(found) ? found : join(home, 'apps', 'cli', 'dist', 'index.js');
};
const data = () => {
  const at = args.indexOf('--data');
  return at >= 0 ? args[at + 1] : (process.env.NETROBOT_DATA ?? join(homedir(), '.netrobot'));
};

process.env.NETROBOT_VERSIONS = versions;
const current = read();
// Only a version that has just been installed and never started is watched.
if (!current.backup || args[0] !== 'start') {
  process.argv = [process.argv[0], program(current.version), ...args];
  await import(pathToFileURL(program(current.version)).href);
} else {
  mkdirSync(versions, { recursive: true });
  const ready = join(versions, 'ready');
  rmSync(ready, { force: true });
  const run = (version, watch) =>
    spawn(process.execPath, [program(version), ...args], {
      stdio: 'inherit',
      env: { ...process.env, ...(watch && { NETROBOT_READY: ready }) },
    });
  let child = run(current.version, true);
  const stop = () => child.kill();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const settled = setInterval(() => {
    if (!existsSync(ready)) return;
    // It works. The backup is kept, and is no longer a way back by itself.
    writeFileSync(
      pointer,
      JSON.stringify({ version: current.version, previous: current.previous }),
    );
    clearInterval(settled);
  }, 500);
  const ended = (code) => {
    clearInterval(settled);
    process.exit(code ?? 0);
  };
  child.on('exit', (code) => {
    if (existsSync(ready) || code === 0 || code === null) return ended(code);
    clearInterval(settled);
    console.error('The new version did not start. Going back to the one before.');
    const restored = spawn(
      process.execPath,
      [program(current.previous), 'restore', current.backup, '--data', data()],
      { stdio: 'inherit' },
    );
    restored.on('exit', (failed) => {
      if (failed) return ended(failed);
      writeFileSync(pointer, JSON.stringify({ version: current.previous }));
      child = run(current.previous, false);
      child.on('exit', ended);
    });
  });
}
