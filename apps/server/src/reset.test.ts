import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { resetPassword, startServer } from './index.js';

let data: string;
let server: Awaited<ReturnType<typeof startServer>>;
const bundled = fileURLToPath(new URL('../../../plugins', import.meta.url));

beforeAll(async () => {
  data = await mkdtemp(join(tmpdir(), 'netrobot-reset-'));
  server = await startServer({ port: 0, data, bundled });
});
afterAll(async () => {
  await server?.stop();
  await rm(data, { recursive: true, maxRetries: 5 });
});

const send = (path: string, cookie: string, body?: object) =>
  fetch(`${server.url}${path}`, {
    headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
const signIn = async (password: string) => {
  const reply = await send('/api/auth/sign-in', '', { password });
  return reply.ok ? reply.headers.get('set-cookie')!.split(';')[0]! : '';
};

test('a changed or reset password signs everyone out, keeps what there was, and is recorded', async () => {
  const first = await signIn('netro');
  expect(await (await send('/api/auth', first)).json()).toMatchObject({ mustChange: true });
  const password = 'the first password';
  expect((await send('/api/state', first)).status).toBe(401);
  const chosen = await send('/api/auth/password', first, { password: 'my own password' });
  expect(await chosen.json()).toMatchObject({ recoveryCode: expect.any(String) });
  const mine = chosen.headers.get('set-cookie')!.split(';')[0]!;
  const wrong = await send('/api/auth/password', mine, { password });
  expect(wrong.status).toBe(401);
  const current = 'my own password';
  const changed = await send('/api/auth/password', mine, { password, current });
  expect(changed.status).toBe(200);
  expect((await send('/api/state', mine)).status).toBe(401);
  const session = changed.headers.get('set-cookie')!.split(';')[0]!;
  const agents = async (cookie: string) =>
    ((await (await send('/api/state', cookie)).json()) as { agents: unknown[] }).agents;
  const before = await agents(session);

  // While NetroBot is running, as the command line does it.
  await resetPassword('the second password', { data, bundled });

  expect((await send('/api/state', session)).status).toBe(401);
  expect(await signIn('the first password')).toBe('');
  const again = await signIn('the second password');
  expect(await agents(again)).toEqual(before);
  const activity = (await (await send('/api/activity', again)).json()) as { items: unknown[] };
  expect(activity.items).toContainEqual(expect.objectContaining({ action: 'password.reset' }));
});
