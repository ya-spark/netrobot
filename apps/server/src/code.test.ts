import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CodeNews } from '@netrobot/api';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { Code } from './code.js';
import { startServer } from './index.js';

const pretend = fileURLToPath(new URL('../test/pretend-netro.mjs', import.meta.url));

let root: string;
let folder: string;
let code: Code;
const start = (more: object = {}) =>
  new Code({
    ...{ command: async () => process.execPath, args: [pretend] },
    ...{ env: { PRETEND_PROJECT: folder }, ...more },
  });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-code-'));
  folder = join(root, 'shop');
  await mkdir(folder);
  await writeFile(join(folder, 'a.txt'), 'one\n');
  code = start();
});
afterEach(async () => {
  await code.stop();
  await rm(root, { recursive: true, maxRetries: 10, retryDelay: 100 });
});

/** Puts the news together, as the app does. */
async function look(id: string) {
  const talk = await code.chat(folder, id);
  const seen = { now: undefined as CodeNews | undefined, leave: () => undefined as void };
  seen.leave = talk.watch((news) => {
    const items = [...(seen.now?.items ?? []).slice(0, news.from), ...news.items];
    // A copy, as it goes over the network.
    seen.now = structuredClone({ ...news, items });
  });
  return { talk, seen };
}

test('a change waits for the person, and is shown whole', async () => {
  expect(await code.projects()).toEqual({
    ...{ installed: true, projects: [{ name: 'shop', root: folder }] },
  });
  const { talk, seen } = await look(await code.begin(folder));
  expect(seen.now).toMatchObject({ working: false, options: [{ id: 'mode', value: 'ask' }] });
  talk.send('Make it two');
  await vi.waitFor(() => expect(seen.now?.question).toBeDefined());
  expect(() => talk.send('And more')).toThrow('still working');
  expect(code.asks()).toBe(1);
  const question = seen.now!.question!;
  expect(question).toMatchObject({
    title: 'Change a.txt?',
    diffs: [{ path: 'a.txt', lines: '@@ -1,1 +1,1 @@\n-one\n+two\n' }],
    options: [
      { name: 'Allow once', yes: true },
      { name: 'Deny once', yes: false },
    ],
  });
  expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('one\n');
  expect(() => talk.answer('another', question.options[0]!.id)).toThrow('answered already');
  expect(() => talk.answer(question.id, 'another')).toThrow('no such answer');
  talk.answer(question.id, question.options[0]!.id);
  await vi.waitFor(() => expect(seen.now?.working).toBe(false));
  expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('two\n');
  expect(seen.now!.items).toEqual([
    { type: 'user', text: 'Make it two' },
    { type: 'agent', text: 'I will look.' },
    expect.objectContaining({ type: 'step', title: 'Changing a.txt', state: 'done' }),
    { type: 'agent', text: 'Done.' },
  ]);
  expect(code.asks()).toBe(0);
});

test('stopping allows nothing, and an earlier chat can be opened', async () => {
  const { talk, seen } = await look(await code.begin(folder));
  talk.send('Make it two');
  await vi.waitFor(() => expect(seen.now?.question).toBeDefined());
  code.stopWork();
  await vi.waitFor(() => expect(seen.now?.working).toBe(false));
  expect(seen.now!.question).toBeUndefined();
  expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('one\n');

  expect(await code.chats(folder)).toEqual([{ id: 'old', title: 'Before' }]);
  const { talk: old, seen: before } = await look('old');
  expect(before.now!.items.map((item) => 'text' in item && item.text)).toEqual([
    ...['Hello', 'Hello to you'],
  ]);
  await old.choose('mode', 'plan');
  await vi.waitFor(() => expect(before.now!.options[0]!.value).toBe('plan'));
  await expect(code.chat(folder, 'none')).rejects.toMatchObject({ code: 'not_found' });
});

test('it says what is wrong, and begins again after Netro Code has ended', async () => {
  const { talk, seen } = await look(await code.begin(folder));
  talk.send('break');
  await vi.waitFor(() => expect(seen.now).toMatchObject({ working: false, problem: 'It broke.' }));
  expect(await code.begin(folder)).toBe('new1');
  await writeFile(join(folder, 'open'), '');
  await expect(code.begin(folder)).rejects.toThrow('It is open.');
  await expect(code.begin('shop')).rejects.toMatchObject({ code: 'invalid' });
  await expect(code.begin(join(root, 'nowhere'))).rejects.toThrow(/^There is no such folder\.$/);

  const without = start({ command: async () => join(root, 'nothing-here') });
  expect(await without.projects()).toEqual({ installed: false, projects: [] });
  if (process.platform !== 'win32')
    await expect(without.begin(folder)).rejects.toMatchObject({ code: 'unavailable' });
  await without.stop();
});

test('it ends when nobody looks and nothing is worked on, so that a terminal can use the project', async () => {
  await code.stop();
  code = start({ idle: 100 });
  const { talk, seen } = await look(await code.begin(folder));
  talk.send('wait');
  seen.leave();
  await new Promise((done) => setTimeout(done, 500));
  // It is still the same program, which counts its chats.
  expect(await code.begin(folder)).toBe('new2');
  talk.stop();
  await new Promise((done) => setTimeout(done, 1500));
  expect(await code.begin(folder)).toBe('new1');
});

let server: Awaited<ReturnType<typeof startServer>>;
let data: string;
beforeAll(async () => {
  data = await mkdtemp(join(tmpdir(), 'netrobot-code-data-'));
});
afterAll(async () => {
  await server?.stop();
  await rm(data, { recursive: true, maxRetries: 10, retryDelay: 100 });
});

test('only the owner gets to it, and a pause stops it', async () => {
  const bundled = fileURLToPath(
    new URL('../../../packages/core/test-plugins/good', import.meta.url),
  );
  const command = { command: async () => process.execPath, args: [pretend] };
  const env = { PRETEND_PROJECT: folder };
  server = await startServer({ port: 0, data, bundled, code: { ...command, env } });
  let cookie = '';
  const call = async (path: string, body?: object) => {
    const response = await fetch(`${server.url}/api/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return { status: response.status, body: (await response.json()) as Record<string, string> };
  };
  const place = `folder=${encodeURIComponent(folder)}`;
  for (const path of ['projects', `chats?${place}`, `events?${place}&id=old`])
    expect((await call(`code/${path}`)).status, path).toBe(401);
  expect((await call('code/chats', { folder })).status).toBe(401);

  await call('auth/sign-in', { password: 'open sesame' });
  await call('auth/password', { password: 'my own password' });
  expect((await call('code/projects')).body).toMatchObject({ installed: true });
  const { id } = (await call('code/chats', { folder })).body;
  const events = await fetch(`${server.url}/api/code/events?${place}&id=${id}`, {
    headers: { cookie },
  });
  const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toContain('"working":false');
  expect((await call('code/messages', { folder, id, text: 'Go' })).status).toBe(200);
  await vi.waitFor(async () => expect((await call('state')).body).toMatchObject({ codeAsks: 1 }));
  await call('pause', { paused: true });
  await vi.waitFor(async () => expect((await call('state')).body).toMatchObject({ codeAsks: 0 }));
  await vi.waitFor(async () =>
    expect(await call('code/messages', { folder, id, text: 'Go' })).toMatchObject({
      ...{ status: 503, body: { message: 'Everything is paused. Press Resume first.' } },
    }),
  );
  // An open page does not keep it from closing.
  await server.stop();
});
