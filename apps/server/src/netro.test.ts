import type { Agent, Gateway } from '@netro-runtime/contracts';
import type { AppState, Memories } from '@netrobot/api';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startServer } from './index.js';

let data: string;
let server: Awaited<ReturnType<typeof startServer>>;
let session = '';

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

beforeAll(async () => {
  data = await mkdtemp(join(tmpdir(), 'netrobot-netro-'));
  server = await startServer({ port: 0, data });
  await call('/api/auth/sign-in', 'POST', { username: 'netro', password: 'netro' });
  await call('/api/auth/password', 'POST', { password: 'my own password' });
});
afterAll(async () => {
  await server?.stop();
  await rm(data, { recursive: true, maxRetries: 5 });
});

test('no request can delete or rename Netro, or give another agent what is Netro’s', async () => {
  const { mainId, agents, working } = await call<AppState>('/api/state');
  expect(agents).toMatchObject([{ id: mainId, name: 'Netro' }]);
  expect(working).toEqual([]);
  const refused = { status: 403 };
  await expect(call(`/api/agents/${mainId}`, 'DELETE')).rejects.toMatchObject(refused);
  await expect(call(`/api/agents/${mainId}`, 'PATCH', { name: 'Max' })).rejects.toMatchObject(
    refused,
  );
  await expect(call('/api/agents', 'POST', { name: 'Inbox' })).rejects.toMatchObject({
    status: 400,
  });
  const model = { pluginId: 'openai', model: 'auto' };
  const { id } = await call<Agent>('/api/agents', 'POST', { name: 'Inbox', model });
  const own = (await call<Gateway[]>('/api/gateways')).find(
    ({ name }) => name === 'NetroBot itself',
  )!;
  const changes = [{ skillIds: ['x'] }, { memoryIds: [mainId] }, { gatewayIds: [own.id] }];
  for (const change of changes) {
    await expect(call(`/api/agents/${id}`, 'PATCH', change)).rejects.toMatchObject(refused);
  }
  const templates = await call<{ templateId: string }[]>('/api/templates');
  expect(templates.length).toBeGreaterThan(0);
  expect(templates.map(({ templateId }) => templateId)).not.toContain('assistant');
});

test('a memory is given to agents on its own page', async () => {
  const { mainId, agents } = await call<AppState>('/api/state');
  const other = agents.find(({ id }) => id !== mainId)!;
  const { id } = await call<{ id: string }>('/api/memories/places', 'POST', { name: 'Client' });
  const users = async () =>
    (await call<Memories>('/api/memories')).places.find((place) => place.id === id)!.agentIds;
  expect(await users()).toEqual([mainId]);
  await call(`/api/memories/places/${id}/agents`, 'PUT', { agentIds: [other.id] });
  expect((await users()).sort()).toEqual([mainId, other.id].sort());
});
