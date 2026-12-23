import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { startServer } from './index.js';

let data: string;
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  data = await mkdtemp(join(tmpdir(), 'netrobot-api-'));
  const bundled = fileURLToPath(
    new URL('../../../packages/core/test-plugins/good', import.meta.url),
  );
  server = await startServer({ port: 0, data, bundled });
});
afterAll(async () => {
  await server?.stop();
  await rm(data, { recursive: true, maxRetries: 5 });
});

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${server.url}${path}`, {
    method,
    ...(body !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const reply = (await response.json()) as T;
  if (!response.ok) throw Object.assign(new Error(), { status: response.status, reply });
  return reply;
}

test('a message is answered, live and in the chat', async () => {
  const { agents } = await call<{ agents: { id: string; name: string }[] }>('/api/state');
  // The test plugins have their own template for the first agent.
  const agent = agents[0]!;
  await call(`/api/agents/${agent.id}`, 'PATCH', {
    model: { pluginId: 'example-models', model: 'echo' },
  });
  const sent = await call<{ jobId: string; chatId: string }>(
    `/api/agents/${agent.id}/messages`,
    'POST',
    { text: 'slowly say this' },
  );
  const events = await (await fetch(`${server.url}/api/jobs/${sent.jobId}/events`)).text();
  expect(events).toContain('"type":"text"');
  expect(events).toContain('{"type":"ended","status":"done"}');
  const chat = await call<{ messages: { text: string }[]; jobs: unknown[] }>(
    `/api/chats/${sent.chatId}`,
  );
  expect(chat.messages.map(({ text }) => text)).toEqual([
    'slowly say this',
    'You said: slowly say this',
  ]);
  expect(chat.jobs).toEqual([]);
});

test('a job that failed says why, even to one who looks later', async () => {
  const { agents } = await call<{ agents: { id: string }[] }>('/api/state');
  const sent = await call<{ jobId: string; chatId: string }>(
    `/api/agents/${agents[0]!.id}/messages`,
    'POST',
    { text: 'break' },
  );
  await vi.waitFor(async () => {
    const { jobs } = await call<{ jobs: { status: string }[] }>(`/api/chats/${sent.chatId}`);
    expect(jobs[0]?.status).toBe('failed');
  });
});

test('refuses a page from another website', async () => {
  const response = await fetch(`${server.url}/api/pause`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://example.com' },
    body: '{"paused":true}',
  });
  expect(response.status).toBe(403);
  expect(await call<{ paused: boolean }>('/api/state')).toMatchObject({ paused: false });
});

test('keeps an added file, and never shows a web page as one', async () => {
  const added = await fetch(`${server.url}/api/files?name=a.html&type=text/html`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: '<script>alert(1)</script>',
  });
  const { id, bytes } = (await added.json()) as { id: string; bytes: number };
  expect(bytes).toBe(25);
  const shown = await fetch(`${server.url}/api/files/${id}`);
  expect(shown.headers.get('content-type')).toBe('application/octet-stream');
  expect(shown.headers.get('content-disposition')).toContain('attachment');
});

test('lists plugins and models, and says what is wrong with a setting', async () => {
  const plugins = await call<{ id: string }[]>('/api/plugins');
  expect(plugins.map(({ id }) => id)).toContain('example-models');
  expect(await call('/api/models')).toMatchObject([
    { pluginId: 'example-models', models: [{ id: 'echo' }] },
  ]);
  await expect(call('/api/plugins/nothing/settings', 'PUT', {})).rejects.toMatchObject({
    status: 404,
  });
});

test('sets a limit and a price, and warns near the limit', async () => {
  const price = { pluginId: 'example-models', model: 'echo', price: { input: 1, output: 2 } };
  await call('/api/costs/price', 'PUT', price);
  await call('/api/costs/cap', 'PUT', { cap: 0 });
  expect(await call('/api/costs')).toMatchObject({
    cap: 0,
    prices: { 'example-models/echo': { input: 1, output: 2 } },
  });
  expect(await call('/api/state')).toMatchObject({ nearCap: { cap: 0 } });
  await call('/api/costs/cap', 'PUT', { cap: null });
  expect(await call('/api/state')).not.toHaveProperty('nearCap');
});
