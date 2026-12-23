import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startServer } from './index.js';

let webRoot: string;
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  webRoot = await mkdtemp(join(tmpdir(), 'netrobot-'));
  await writeFile(join(webRoot, 'index.html'), '<h1>NetroBot</h1>');
  server = await startServer({ port: 0, webRoot });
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
