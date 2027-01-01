import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ArtefactComments,
  ArtefactShares,
  Letter,
  LiveEvent,
  SharedArtefact,
  SharedComments,
} from '@netrobot/api';
import { dataFolder, NetroBot, originals, type PluginPackage } from '@netrobot/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { api } from './api.js';

let base: string;
let netrobot: NetroBot;
let server: FastifyInstance;
const routes: { method: string; url: string }[] = [];

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'netrobot-users-'));
  const found = await originals();
  netrobot = await NetroBot.start({
    folder: dataFolder(join(base, 'data')),
    packages: found.filter((item): item is PluginPackage => 'manifest' in item),
  });
  server = Fastify();
  server.addHook('onRoute', ({ method, url }) => {
    for (const one of [method].flat()) routes.push({ method: one, url });
  });
  api(server, () => netrobot, '0');
  await server.ready();
  await call(owner, 'POST', '/api/auth/sign-in', { username: 'netro', password: 'netro' });
  await call(owner, 'POST', '/api/auth/password', { password: 'my own password' });
});
afterAll(async () => {
  await server?.close();
  await netrobot?.stop();
  await rm(base, { recursive: true, maxRetries: 5 });
});

/** One browser. */
type Browser = { cookie: string };
const owner: Browser = { cookie: '' };

async function ask(browser: Browser, method: string, url: string, payload?: object) {
  const reply = await server.inject({
    method: method as 'GET',
    url,
    headers: { host: 'localhost', cookie: browser.cookie },
    ...(payload && { payload }),
  });
  const set = reply.headers['set-cookie'];
  if (typeof set === 'string') browser.cookie = set.split(';')[0]!;
  return reply;
}
async function call<T>(browser: Browser, method: string, url: string, body?: object): Promise<T> {
  const reply = await ask(browser, method, url, body);
  if (reply.statusCode !== 200) throw new Error(`${reply.statusCode} ${reply.body}`);
  return reply.json<T>();
}

const invite = async (email: string) => {
  const { id } = await call<{ id: string }>(owner, 'POST', '/api/users', { name: 'Sam', email });
  const letter = await call<Letter>(owner, 'POST', `/api/users/${id}/invitation`, {});
  return { id, token: /#\/join\/(\S+)/.exec(letter.text)![1]! };
};
const join_ = async (email: string) => {
  const { id, token } = await invite(email);
  const browser: Browser = { cookie: '' };
  await call(browser, 'POST', '/api/auth/invitation', { token, password: 'their password' });
  return { id, browser };
};
const slides = {
  theme: 'plain',
  slides: [
    {
      ...{ id: 's1', layout: 'text', title: 'Offer', text: 'What we do' },
      ...{ notes: 'Our margin is 40%', more: 'Left from another layout' },
    },
  ],
};
const make = async () => {
  const { id } = await call<{ id: string }>(owner, 'POST', '/api/artefacts', { kind: 'slides' });
  await call(owner, 'PUT', `/api/artefacts/${id}`, { revision: 1, content: slides, name: 'Deck' });
  return id;
};

test('an invitation works once, and a wrong password never slows the owner', async () => {
  const { token } = await invite('Sam@Example.com');
  const sam: Browser = { cookie: '' };
  // Before they chose one, no password fits, and not the first one of the owner either.
  for (const password of ['netro', '', 'x']) {
    const username = 'sam@example.com';
    expect((await ask(sam, 'POST', '/api/auth/sign-in', { username, password })).statusCode).toBe(
      401,
    );
  }
  expect(await call(sam, 'POST', '/api/auth/invitation', { token })).toMatchObject({ name: 'Sam' });
  const short = { token, password: 'short' };
  expect((await ask(sam, 'POST', '/api/auth/invitation', short)).statusCode).toBe(400);
  const password = 'their password';
  await call(sam, 'POST', '/api/auth/invitation', { token, password });
  expect((await ask(sam, 'POST', '/api/auth/invitation', { token, password })).statusCode).toBe(
    404,
  );
  expect(await call(sam, 'GET', '/api/who')).toEqual({
    ...{ owner: false, name: 'Sam', email: 'sam@example.com' },
  });

  const guess = { username: 'sam@example.com', password: 'wrong' };
  const other: Browser = { cookie: '' };
  const said: string[] = [];
  for (let n = 0; n < 8; n++) {
    const reply = await ask(other, 'POST', '/api/auth/sign-in', guess);
    said.push(`${reply.statusCode}`);
  }
  expect(said.at(-1)).toBe('429');
  const nobody = { username: 'nobody@example.com', password: 'wrong' };
  const unknown = await ask(other, 'POST', '/api/auth/sign-in', nobody);
  expect(unknown.json()).toEqual({ message: 'That username or password is not right.' });
  await call({ cookie: '' }, 'POST', '/api/auth/sign-in', {
    ...{ username: 'netro', password: 'my own password' },
  });
});

test('a user can change their own password, and that of nobody else', async () => {
  const { browser } = await join_('pat@example.com');
  const next = 'another password';
  const wrong = { current: 'my own password', password: next };
  expect((await ask(browser, 'POST', '/api/auth/password', wrong)).statusCode).toBe(401);
  const reply = await call(browser, 'POST', '/api/auth/password', {
    ...{ current: 'their password', password: next },
  });
  // The recovery code is for the owner.
  expect(reply).toEqual({});
  await call({ cookie: '' }, 'POST', '/api/auth/sign-in', {
    ...{ username: 'PAT@example.com', password: next },
  });
  await call({ cookie: '' }, 'POST', '/api/auth/sign-in', {
    ...{ username: 'netro', password: 'my own password' },
  });
});

test('every address but their own is closed to a user', async () => {
  const { browser, id: userId } = await join_('eve@example.com');
  const artefactId = await make();
  expect(routes.length).toBeGreaterThan(150);
  const open: string[] = [];
  for (const { method, url } of routes) {
    // Those to sign in and out have tests of their own.
    if (method === 'HEAD' || url.startsWith('/api/auth')) continue;
    const real = url
      .replace('/api/artefacts/:id', `/api/artefacts/${artefactId}`)
      .replace(':userId', userId)
      .replace(/:\w+/g, 'x')
      .replaceAll('*', 'x');
    const body = ['GET', 'DELETE'].includes(method) ? undefined : {};
    const { statusCode } = await ask(browser, method, real, body);
    if (statusCode !== 403) open.push(`${method} ${url} ${statusCode}`);
  }
  expect(open.sort()).toEqual([
    'GET /api/shared 200',
    'GET /api/shared/:id 404',
    'GET /api/shared/:id/comments 404',
    'GET /api/shared/:id/live 404',
    'GET /api/shared/:id/pictures/:pictureId 404',
    'GET /api/who 200',
    'POST /api/shared/:id/comments 400',
  ]);
});

test('a user sees what is shared with them, and nothing that is not on it', async () => {
  const { id: userId, browser } = await join_('kim@example.com');
  const { browser: other } = await join_('lee@example.com');
  const id = await make();
  const at = `/api/shared/${id}`;
  await call(owner, 'POST', `/api/artefacts/${id}/comments`, { text: 'Is this too cheap?' });
  expect((await ask(browser, 'GET', at)).statusCode).toBe(404);

  const share = (body: object) => call(owner, 'PUT', `/api/artefacts/${id}/shares/${userId}`, body);
  await share({ access: 'view' });
  const seen = await ask(browser, 'GET', at);
  expect(seen.json<SharedArtefact>()).toMatchObject({ name: 'Deck', access: 'view' });
  for (const secret of ['margin', 'another layout', 'folder', 'hasOriginal', 'preview']) {
    expect(seen.body).not.toContain(secret);
  }
  // What the owner wrote before it was shared stays with them.
  expect(await call(browser, 'GET', `${at}/comments`)).toEqual({ threads: [] });
  expect((await ask(browser, 'POST', `${at}/comments`, { text: 'Hi' })).statusCode).toBe(403);
  expect((await ask(other, 'GET', at)).statusCode).toBe(404);
  expect((await ask(other, 'GET', `${at}/live`)).statusCode).toBe(404);

  await share({ access: 'comment' });
  const { threadId } = await call<{ threadId: string }>(browser, 'POST', `${at}/comments`, {
    ...{ text: 'Can it be June?', place: { slideId: 's1' } },
  });
  const comments = `/api/artefacts/${id}/comments`;
  await call(owner, 'POST', comments, { text: 'Yes', threadId });
  await call(owner, 'POST', comments, { text: 'If they pay', threadId, onlyMe: true });
  const theirs = await call<SharedComments>(browser, 'GET', `${at}/comments`);
  expect(theirs.threads).toHaveLength(1);
  expect(theirs.threads[0]!.comments).toMatchObject([
    { from: 'you', text: 'Can it be June?' },
    { from: 'person', by: 'The owner', text: 'Yes' },
  ]);
  const { threads } = await call<ArtefactComments>(owner, 'GET', comments);
  expect(threads.map(({ comments }) => comments.length)).toEqual([1, 3]);
  // They cannot answer what they cannot see, and so not find it either.
  const hidden = { text: 'Hi', threadId: threads[0]!.id };
  expect((await ask(browser, 'POST', `${at}/comments`, hidden)).statusCode).toBe(404);

  await call(owner, 'PUT', `/api/artefacts/${id}/shares`, { paused: true });
  expect((await ask(browser, 'GET', at)).statusCode).toBe(404);
  expect(await call(browser, 'GET', '/api/shared')).toEqual([]);
  await call(owner, 'PUT', `/api/artefacts/${id}/shares`, { paused: false });
  expect(await call(browser, 'GET', '/api/shared')).toMatchObject([{ id, name: 'Deck' }]);

  const now = Date.now();
  await share({ access: 'view', ends: new Date(now + 60_000).toISOString() });
  expect((await ask(browser, 'GET', at)).statusCode).toBe(200);
  vi.useFakeTimers({ toFake: ['Date'], now: now + 61_000 });
  expect((await ask(browser, 'GET', at)).statusCode).toBe(404);
  vi.useRealTimers();

  await call(owner, 'DELETE', `/api/users/${userId}`);
  expect((await ask(browser, 'GET', '/api/who')).statusCode).toBe(401);
});

test('a picture that was taken out is no longer given to users', async () => {
  const { id: userId, browser } = await join_('ana@example.com');
  const id = await make();
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const picture = await netrobot.artefacts.addPicture(
    netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' }),
    ...([id, 'a.png', png] as const),
  );
  await call(owner, 'PUT', `/api/artefacts/${id}/shares/${userId}`, { access: 'view' });
  const at = `/api/shared/${id}/pictures/${picture}`;
  expect((await ask(browser, 'GET', at)).statusCode).toBe(404);
  const [slide] = slides.slides;
  const shown = { ...slide, layout: 'picture', picture: { id: picture, alt: '' } };
  await call(owner, 'PUT', `/api/artefacts/${id}`, {
    ...{ revision: 2, content: { ...slides, slides: [shown] } },
  });
  expect((await ask(browser, 'GET', at)).statusCode).toBe(200);
  // It is still kept with a slide that does not show it.
  await call(owner, 'PUT', `/api/artefacts/${id}`, {
    ...{ revision: 3, content: { ...slides, slides: [{ ...shown, layout: 'text' }] } },
  });
  expect((await ask(browser, 'GET', at)).statusCode).toBe(404);
});

test('a change is told at once, and the end of sharing too', async () => {
  const { id: userId, browser } = await join_('joe@example.com');
  const id = await make();
  await call(owner, 'PUT', `/api/artefacts/${id}/shares/${userId}`, { access: 'view' });
  const url = await server.listen({ port: 0, host: '127.0.0.1' });
  const listen = async (path: string) => {
    const signed = netrobot.newSession(path.includes('shared') ? userId : 'owner');
    const reply = await fetch(`${url}${path}`, {
      headers: { cookie: `netrobot_${new URL(url).port}=${await signed}` },
    });
    const events: LiveEvent[] = [];
    const done = (async () => {
      for await (const part of reply.body!.pipeThrough(new TextDecoderStream())) {
        for (const [, line] of part.matchAll(/^data: (.*)$/gm)) events.push(JSON.parse(line!));
      }
    })();
    return { events, done };
  };
  const mine = await listen(`/api/artefacts/${id}/live`);
  const theirs = await listen(`/api/shared/${id}/live`);
  await vi.waitFor(() => expect(mine.events.at(-1)).toEqual({ type: 'here', names: ['Sam'] }));
  await call(owner, 'PUT', `/api/artefacts/${id}`, { revision: 2, name: 'New name' });
  await vi.waitFor(() => expect(theirs.events).toEqual([{ type: 'content' }]));
  await call(owner, 'DELETE', `/api/artefacts/${id}/shares/${userId}`);
  await theirs.done;
  expect(theirs.events.at(-1)).toEqual({ type: 'closed' });
  await vi.waitFor(() => expect(mine.events.at(-1)).toEqual({ type: 'here', names: [] }));
  expect((await ask(browser, 'GET', `/api/shared/${id}`)).statusCode).toBe(404);
  const shares = await call<ArtefactShares>(owner, 'GET', `/api/artefacts/${id}/shares`);
  expect(shares).toMatchObject({ with: [], link: `http://localhost/#/shared/${id}` });
});
