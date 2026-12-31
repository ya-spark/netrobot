import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import type { AppState, ChatView, Memories, RunView, Schedule } from '@netrobot/api';
import { startServer } from './index.js';

let data: string;
let server: Awaited<ReturnType<typeof startServer>>;
/** The cookie a browser would keep. */
let session = '';

const json = { 'content-type': 'application/json' };

async function signIn(password: string) {
  await call('/api/auth/sign-in', 'POST', { password });
}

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
    headers: { cookie: session, ...(body !== undefined && json) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const set = response.headers.get('set-cookie');
  if (set) session = set.split(';')[0]!;
  const reply = (await response.json()) as T;
  if (!response.ok) throw Object.assign(new Error(), { status: response.status, reply });
  return reply;
}

test('nothing works until the first password is changed', async () => {
  await expect(call('/api/state')).rejects.toMatchObject({ status: 401 });
  await expect(call('/api/auth/sign-in', 'POST', { password: 'guess' })).rejects.toMatchObject({
    status: 401,
  });
  await signIn('open sesame');
  expect(await call('/api/auth')).toMatchObject({ signedIn: true, mustChange: true });
  await expect(call('/api/state')).rejects.toMatchObject({ status: 401 });
  await expect(call('/api/plugins')).rejects.toMatchObject({ status: 401 });
});

test('a new owner gets a reply after a password and an AI model, and nothing else', async () => {
  const changed = await call('/api/auth/password', 'POST', { password: 'my own password' });
  expect(changed).toHaveProperty('recoveryCode');
  const before = await call<{ setup: boolean; agents: { id: string }[] }>('/api/state');
  expect(before.setup).toBe(true);
  await call('/api/setup', 'POST', { pluginId: 'example-models' });
  expect(await call('/api/state')).toMatchObject({ setup: false });
  const sent = await call<{ chatId: string }>(
    `/api/agents/${before.agents[0]!.id}/messages`,
    'POST',
    { text: 'hello' },
  );
  await vi.waitFor(async () => {
    const chat = await call<{ messages: unknown[] }>(`/api/chats/${sent.chatId}`);
    expect(chat.messages).toHaveLength(2);
  });
});

test('signing out ends the session', async () => {
  const mine = session;
  await call('/api/auth/sign-out', 'POST');
  session = mine;
  await expect(call('/api/state')).rejects.toMatchObject({ status: 401 });
  await signIn('my own password');
});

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
  const events = await (
    await fetch(`${server.url}/api/jobs/${sent.jobId}/events`, { headers: { cookie: session } })
  ).text();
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
    headers: { ...json, cookie: session, origin: 'https://example.com' },
    body: '{"paused":true}',
  });
  expect(response.status).toBe(403);
  expect(await call<{ paused: boolean }>('/api/state')).toMatchObject({ paused: false });
});

test('keeps an added file, and never shows a web page as one', async () => {
  const added = await fetch(`${server.url}/api/files?name=a.html&type=text/html`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', cookie: session },
    body: '<script>alert(1)</script>',
  });
  const { id, bytes } = (await added.json()) as { id: string; bytes: number };
  expect(bytes).toBe(25);
  const shown = await fetch(`${server.url}/api/files/${id}`, { headers: { cookie: session } });
  expect(shown.headers.get('content-type')).toBe('application/octet-stream');
  expect(shown.headers.get('content-disposition')).toContain('attachment');
});

test('lists plugins and models, and says what is wrong with a setting', async () => {
  const plugins = await call<{ id: string }[]>('/api/plugins');
  expect(plugins.map(({ id }) => id)).toContain('example-models');
  expect(await call('/api/models')).toMatchObject([
    { pluginId: 'example-models', models: [{ id: 'echo' }, { id: 'auto' }] },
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

test('memories can be taken in, changed, downloaded and deleted', async () => {
  const item = {
    id: 'memory-1',
    text: 'Likes green tea',
    layer: 'user',
    ownerId: 'owner',
    source: { type: 'chat', id: 'a/b' },
    sensitive: false,
    savedAt: '2026-01-01T00:00:00.000Z',
  };
  expect(await call('/api/memories/import', 'POST', [item])).toMatchObject({ moved: 1 });
  await call('/api/memories/memory-1', 'PATCH', { text: 'Likes black tea', group: 'Food' });
  const list = await call<{ items: object[]; learning: boolean }>('/api/memories');
  expect(list).toMatchObject({
    items: [{ text: 'Likes black tea', group: 'Food' }],
    learning: true,
  });
  const text = await fetch(`${server.url}/api/memories/export?as=text`, {
    headers: { cookie: session },
  });
  expect(await text.text()).toBe('- Likes black tea (Food, saved 2026-01-01)\n');
  const { id: places } = await call<{ id: string }>('/api/memories/places', 'POST', {
    name: 'Drinks',
  });
  await call('/api/memories/memory-1', 'PATCH', { text: 'Likes black tea', memoryId: places });
  expect(await call('/api/memories')).toMatchObject({
    items: [{ layer: 'named', ownerId: places, group: 'Food' }],
    places: expect.arrayContaining([
      { id: places, name: 'Drinks', kind: 'named', agentIds: [] },
    ]) as unknown,
  });
  await call(`/api/memories/places/${places}`, 'PATCH', { name: 'Tea' });
  // One that is not known here gets a name, so that nothing in it is out of sight.
  await call('/api/memories/import', 'POST', [
    { ...item, id: 'memory-2', layer: 'agent', ownerId: 'from-elsewhere' },
  ]);
  expect(await call('/api/memories')).toMatchObject({
    places: expect.arrayContaining([
      { id: 'from-elsewhere', name: 'Imported', kind: 'named', agentIds: [] },
    ]) as unknown,
  });
  await call('/api/memories/places/from-elsewhere', 'DELETE');

  const { id: clients } = await call<{ id: string }>('/api/memories/places', 'POST', {
    ...{ name: 'Clients', inTopics: true },
  });
  const topics = `/api/memories/places/${clients}/topics`;
  await call(topics, 'POST', { topic: 'Acme' });
  await call('/api/memories', 'POST', { memoryId: clients, text: ' Pays late ', group: 'Acme' });
  await call(topics, 'PATCH', { from: 'Acme', to: 'Apex' });
  const after = await call<Memories>('/api/memories');
  expect(after.places.find(({ id }) => id === clients)).toMatchObject({ topics: ['Apex'] });
  expect(after.items).toContainEqual(
    expect.objectContaining({ ownerId: clients, text: 'Pays late', group: 'Apex' }),
  );
  await call(`${topics}?topic=Apex`, 'DELETE');
  await call('/api/memories/memory-1', 'DELETE');
  expect(await call('/api/memories')).toMatchObject({ items: [] });
});

test('a workflow is made, run and removed, and a wrong step is refused', async () => {
  const { agents } = await call<{ agents: { id: string }[] }>('/api/state');
  const agentId = agents[0]!.id;
  const steps = [
    { type: 'agent', agentId, text: 'say hi' },
    { type: 'approval', text: 'Good?' },
  ];
  for (const wrong of [
    { type: 'agent', text: 'x' },
    { type: 'magic', text: 'x' },
  ]) {
    await expect(
      call('/api/workflows', 'PUT', { name: 'Hi', steps: [wrong] }),
    ).rejects.toMatchObject({ status: 400 });
  }
  const { id } = await call<{ id: string }>('/api/workflows', 'PUT', { name: 'Hi', steps });
  await call(`/api/workflows/${id}/run`, 'POST', {});
  const asked = await vi.waitFor(async () => {
    const [found] = await call<{ id: string; shown: string }[]>('/api/changes');
    expect(found!.shown).toContain('Good?');
    return found!;
  });
  await call(`/api/changes/${encodeURIComponent(asked.id)}`, 'POST', {
    yes: true,
    shown: asked.shown,
  });
  await vi.waitFor(async () => {
    const [view] = await call<{ last: { state: string } }[]>('/api/workflows');
    expect(view!.last.state).toBe('done');
  });
  expect(await call(`/api/agents/${agentId}/tools`)).toBeInstanceOf(Array);
  await call(`/api/workflows/${id}`, 'DELETE');
  expect(await call('/api/workflows')).toEqual([]);
});

test('another program starts work with the key of its address, and not without', async () => {
  const { agents } = await call<{ agents: { id: string }[] }>('/api/state');
  const agentId = agents[0]!.id;
  const rule = {
    name: 'Door',
    paused: false,
    on: { type: 'web', settings: { agentId } },
    start: { type: 'agent', agentId, text: 'Tell me' },
  };
  const { id, key } = await call<{ id: string; key: string }>('/api/schedules', 'PUT', rule);
  // Neither signed in nor in JSON.
  const send = (given: string) =>
    fetch(`${server.url}/api/hooks/${id}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${given}`, 'x-event-id': '1' },
      body: 'It is open',
    });
  expect((await send('wrong')).status).toBe(403);
  expect((await send(key)).status).toBe(202);
  expect((await send(key)).status).toBe(202);
  await vi.waitFor(async () => {
    const { items } = await call<{ items: { state: string }[] }>(`/api/schedules/${id}/runs`);
    expect(items).toMatchObject([{ state: 'done' }]);
  });
  await call(`/api/schedules/${id}`, 'DELETE');
  expect((await send(key)).status).toBe(403);
});

test('a run opens as a chat, is new until then, and joins the past chats once carried on', async () => {
  const { agents } = await call<AppState>('/api/state');
  const agentId = agents[0]!.id;
  const { id } = await call<{ id: string }>('/api/schedules', 'PUT', {
    name: 'Morning',
    paused: true,
    alert: 'telegram',
    on: { type: 'time', cron: '0 9 * * *', timeZone: 'UTC' },
    start: { type: 'agent', agentId, text: 'Good morning' },
  });
  const { runId } = await call<{ runId: string }>(`/api/schedules/${id}/run`, 'POST');
  await vi.waitFor(async () => {
    expect((await call<AppState>('/api/state')).unseen.runs).toBeGreaterThan(0);
  });
  const { run } = await call<RunView>(`/api/runs/${runId}`);
  expect(run).toMatchObject({ name: 'Morning', ruleId: id, unseen: true });
  const { chatId } = run.chat!;
  const view = () => call<ChatView>(`/api/chats/${chatId}`);
  expect((await view()).run!.id).toBe(runId);
  await call(`/api/chats/${chatId}/seen`, 'POST');
  expect((await view()).run!.unseen).toBeUndefined();

  const past = async () =>
    (await call<{ items: { id: string }[] }>(`/api/chats?agentId=${agentId}`)).items;
  expect((await past()).some((chat) => chat.id === chatId)).toBe(false);
  await call(`/api/agents/${agentId}/messages`, 'POST', { chatId, text: 'Tell me more' });
  expect((await past()).some((chat) => chat.id === chatId)).toBe(true);

  await call(`/api/schedules/${id}/paused`, 'POST', { paused: false });
  const all = await call<Schedule[]>('/api/schedules');
  expect(all.find(({ rule }) => rule.id === id)).toMatchObject({
    alert: 'telegram',
    rule: { paused: false },
  });
  await call(`/api/schedules/${id}`, 'DELETE');
  await expect(call(`/api/runs/${runId}`)).rejects.toMatchObject({ status: 404 });
});

test('a question from a service that no longer waits cannot be answered', async () => {
  expect(await call('/api/questions')).toEqual([]);
  await expect(call('/api/questions/gone', 'POST', { values: {} })).rejects.toMatchObject({
    status: 404,
  });
});
