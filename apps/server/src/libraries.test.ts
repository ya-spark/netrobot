import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FolderList, LibraryView } from '@netrobot/api';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { startServer } from './index.js';

let base: string;
let server: Awaited<ReturnType<typeof startServer>>;
let session = '';

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'netrobot-libraries-'));
  server = await startServer({ port: 0, data: join(base, 'data') });
});
afterAll(async () => {
  await server?.stop();
  await rm(base, { recursive: true, maxRetries: 5 });
});

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const raw = typeof body === 'string';
  const response = await fetch(`${server.url}${path}`, {
    method,
    headers: {
      cookie: session,
      ...(body !== undefined && {
        'content-type': raw ? 'application/octet-stream' : 'application/json',
      }),
    },
    ...(body !== undefined && { body: raw ? body : JSON.stringify(body) }),
  });
  const set = response.headers.get('set-cookie');
  if (set) session = set.split(';')[0]!;
  const reply = (await response.json()) as T;
  if (!response.ok) throw Object.assign(new Error(), { status: response.status, reply });
  return reply;
}

test('the owner makes a library, adds a file and a folder, and gives it to an agent', async () => {
  await expect(call('/api/libraries')).rejects.toMatchObject({ status: 401 });
  await expect(call('/api/folders')).rejects.toMatchObject({ status: 401 });
  await call('/api/auth/sign-in', 'POST', { username: 'netro', password: 'netro' });
  await call('/api/auth/password', 'POST', { password: 'my own password' });

  const papers = join(base, 'Papers');
  await mkdir(papers);
  await writeFile(join(papers, 'lease.txt'), 'The lease ends in June.');
  const { id } = await call<{ id: string }>('/api/libraries', 'POST', { name: 'Home' });
  expect(await call(`/api/libraries/${id}/files?name=a%20b.txt`, 'POST', 'hello')).toEqual({
    name: 'a b.txt',
  });
  await expect(
    call(`/api/libraries/${id}/files?name=..%2Fkey.txt`, 'POST', 'x'),
  ).rejects.toMatchObject({ status: 400 });
  await expect(call(`/api/libraries/${id}/file?path=..%2F..%2Fkey.txt`)).rejects.toMatchObject({
    status: 403,
  });

  const shown = await call<FolderList>(`/api/folders?${new URLSearchParams({ path: base })}`);
  expect(shown.folders.map(({ name }) => name)).toContain('Papers');
  await call(`/api/libraries/${id}/folders`, 'POST', { path: papers });

  const [agent] = await call<{ agents: { id: string }[] }>('/api/state').then((s) => s.agents);
  await call(`/api/agents/${agent!.id}/libraries`, 'PUT', { libraryIds: [id] });
  const home = async () =>
    (await call<LibraryView[]>('/api/libraries')).find((library) => library.id === id)!;
  await vi.waitFor(async () =>
    expect(await home()).toMatchObject({
      agentIds: [agent!.id],
      files: [{ name: 'a b.txt', bytes: 5 }],
      folders: [{ files: 1, left: 0 }],
    }),
  );
  await call(`/api/libraries/${id}/own-folders`, 'POST', { path: 'Notes' });
  await call(`/api/libraries/${id}/files?name=c.txt&folder=Notes`, 'POST', 'a passage');
  const at = `${id}/contents?path=Notes`;
  expect(await call(`/api/libraries/${at}`)).toMatchObject({ files: [{ path: 'Notes/c.txt' }] });
  expect(await call(`/api/libraries/${id}/text?path=Notes/c.txt`)).toMatchObject({
    text: 'a passage',
  });
  expect(await call(`/api/libraries/${id}/search?words=passage`)).toEqual([
    { path: 'Notes/c.txt', part: 'a passage' },
  ]);
  await call(`/api/libraries/${id}/own-folders?path=Notes`, 'DELETE');
  const { folders } = await home();
  await call(`/api/libraries/${id}/folders/${folders[0]!.id}`, 'DELETE');
  await call(`/api/libraries/${id}/file?path=a%20b.txt`, 'DELETE');
  expect(await home()).toMatchObject({ files: [], folders: [] });
  await call(`/api/libraries/${id}`, 'DELETE');
  expect((await call<LibraryView[]>('/api/libraries')).map(({ name }) => name)).toEqual([
    'Default library',
  ]);
});
