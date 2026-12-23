import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

let app: ChildProcess | undefined;
let data: string;

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'netrobot-'));
});
afterEach(async () => {
  if (app && app.exitCode === null) {
    app.kill('SIGKILL');
    await once(app, 'close');
  }
  await rm(data, { recursive: true, maxRetries: 5 });
});

function run(...args: string[]) {
  app = spawn(process.execPath, ['apps/cli/dist/index.js', ...args, '--data', data]);
  let output = '';
  app.stdout?.on('data', (data: Buffer) => (output += data));
  app.stderr?.on('data', (data: Buffer) => (output += data));
  return { app, output: () => output };
}

test('starts the server with the built web app', async () => {
  const { output } = run('start', '--port', '0');
  await expect.poll(output, { timeout: 10_000 }).toContain('running at');
  const url = /http:\S+/.exec(output())![0];
  expect((await fetch(`${url}/api/status`)).status).toBe(200);
  expect(await (await fetch(url)).text()).toContain('<div id="root">');
});

test.each([
  ['recovery-code', /code is ([0-9A-Z]{5}-){3}[0-9A-Z]{5}\n/],
  ['restore-originals', /only the plugins it came with/],
])('has the command %s', async (command, message) => {
  const { app, output } = run(command);
  expect(await once(app, 'close')).toEqual([0, null]);
  expect(output()).toMatch(message);
});

test.each([
  [['fly'], 'Unknown command: fly'],
  [['start', '--port', 'abc'], 'The port must be a number'],
  [['start', '--speed'], '--speed'],
])('explains what is wrong with %j', async (args, message) => {
  const { app, output } = run(...args);
  const [code] = (await once(app, 'close')) as [number];
  expect(code).toBe(1);
  expect(output()).toContain(message);
});
