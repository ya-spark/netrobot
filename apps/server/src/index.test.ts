import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { backUpNow, restoreBackup, startServer } from './index.js';

let webRoot: string;
let data: string;
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  webRoot = await mkdtemp(join(tmpdir(), 'netrobot-'));
  await writeFile(join(webRoot, 'index.html'), '<h1>NetroBot</h1>');
  data = join(webRoot, 'data');
  server = await startServer({ port: 0, webRoot, data });
});

afterAll(async () => {
  await server.stop();
  await rm(webRoot, { recursive: true });
});

test('reports its status', async () => {
  const response = await fetch(`${server.url}/api/status`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ name: 'NetroBot', version: '0.0.0' });
});

test('makes its data folder by itself, where it was told to', async () => {
  expect(await readdir(data)).toEqual(expect.arrayContaining(['netrobot.db', 'key', 'files']));
});

test('stops cleanly when the port is taken', async () => {
  const port = Number(new URL(server.url).port);
  const again = startServer({ port, webRoot, data: join(webRoot, 'other') });
  await expect(again).rejects.toMatchObject({ code: 'EADDRINUSE' });
});

test('serves the web app', async () => {
  const response = await fetch(server.url);
  expect(response.headers.get('content-type')).toContain('text/html');
  expect(await response.text()).toContain('NetroBot');
});

test('does not serve files outside the web app', async () => {
  const response = await fetch(`${server.url}/..%2f..%2fpackage.json`);
  expect(response.status).not.toBe(200);
});

test('listens only on this computer', () => {
  expect(new URL(server.url).hostname).toBe('127.0.0.1');
});

test('a backup is not put back under a NetroBot that runs, and is once it stopped', async () => {
  const other = join(webRoot, 'restored');
  const running = await startServer({ port: 0, webRoot, data: other });
  const file = await backUpNow(join(webRoot, 'kept'), other);
  try {
    await expect(restoreBackup(file, other)).rejects.toThrow('NetroBot is running on this data');
    expect((await fetch(`${running.url}/api/status`)).status).toBe(200);
    // Another folder is not in use.
    await restoreBackup(file, join(webRoot, 'empty'));
  } finally {
    await running.stop();
  }
  await restoreBackup(file, other);
});
