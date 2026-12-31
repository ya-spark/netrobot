import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Agent, AgentFolder } from '@netro-runtime/contracts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startServer } from './index.js';

let base: string;
let server: Awaited<ReturnType<typeof startServer>>;
let session = '';

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'netrobot-folders-')));
  server = await startServer({ port: 0, data: join(base, 'data') });
});
afterAll(async () => {
  await server?.stop();
  await rm(base, { recursive: true, maxRetries: 5 });
});

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${server.url}${path}`, {
    method,
    headers: { cookie: session, ...(body !== undefined && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const set = response.headers.get('set-cookie');
  if (set) session = set.split(';')[0]!;
  const reply = (await response.json()) as T;
  if (!response.ok) throw Object.assign(new Error(), { status: response.status, reply });
  return reply;
}

test('the owner gives an agent a folder, changes what it may do there, and takes it away', async () => {
  await expect(call('/api/agents/x/folders')).rejects.toMatchObject({ status: 401 });
  await call('/api/auth/sign-in', 'POST', { username: 'netro', password: 'netro' });
  await call('/api/auth/password', 'POST', { password: 'my own password' });
  const [agent] = (await call<{ agents: Agent[] }>('/api/state')).agents;
  const folders = `/api/agents/${agent!.id}/folders`;
  const path = join(base, 'Work');
  await mkdir(path);

  const careful = { path, access: 'ask', commands: false, trusted: false };
  const { id } = await call<AgentFolder>(folders, 'PUT', careful);
  await call(folders, 'PUT', { ...careful, access: 'change', trusted: true });
  expect(await call(folders)).toEqual([
    { id, agentId: agent!.id, path, access: 'change', commands: false, trusted: true },
  ]);

  // NetroBot's own data is never given, and neither is a folder that is not there.
  for (const wrong of [join(base, 'data'), base, join(base, 'Nowhere')]) {
    await expect(call(folders, 'PUT', { ...careful, path: wrong })).rejects.toBeDefined();
  }
  await expect(call('/api/agents/nobody/folders', 'PUT', careful)).rejects.toMatchObject({
    status: 404,
  });
  await expect(call(`/api/agents/nobody/folders/${id}`, 'DELETE')).rejects.toMatchObject({
    status: 404,
  });
  await call(`${folders}/${id}`, 'DELETE');
  expect(await call(folders)).toEqual([]);
});
