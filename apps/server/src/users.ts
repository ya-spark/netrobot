import type { Scope } from '@netro-runtime/contracts';
import type { CommentPlace, Letter, LiveEvent, WhoAmI } from '@netrobot/api';
import { addressesIn, type NetroBot } from '@netrobot/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { publicUrls } from './recovery.js';
import { shared } from './sharing.js';

const id = { type: 'string', maxLength: 100 };
const text = { type: 'string', minLength: 1, maxLength: 8000 };
const name = { type: 'string', minLength: 1, maxLength: 200 };
const access = { enum: ['view', 'comment'] };
const body = (required: Record<string, object>, optional: Record<string, object> = {}) => ({
  schema: {
    body: {
      type: 'object',
      required: Object.keys(required),
      properties: { ...required, ...optional },
      additionalProperties: false,
    },
  },
});
/** Where a comment is, as both the owner and the users send it. */
export const commentPlace = {
  type: 'object',
  additionalProperties: false,
  properties: {
    quote: { type: 'string', maxLength: 50_000 },
    before: { type: 'string', maxLength: 1000 },
    slideId: id,
    x: { type: 'number' },
    y: { type: 'number' },
    tabId: id,
    cells: { type: 'string', maxLength: 20 },
  },
};

/** The only addresses that answer someone who is not the owner. Anything new is closed to them. */
export const isForUsers = (address: string | undefined) =>
  address === '/api/who' || address === '/api/shared' || address?.startsWith('/api/shared/');

/** The address of the web app, as others can reach it. */
function addressOf(request: FastifyRequest): string {
  const [open] = publicUrls();
  if (open) return open.href.replace(/\/+$/, '');
  const isSafe = request.protocol === 'https' || shared in request.raw.socket;
  return `${isSafe ? 'https' : 'http'}://${request.headers.host}`;
}

/** What is allowed can change while it is open, so it is looked up again this often. */
const beat = 15_000;
/** One browser has a few windows, and not hundreds. */
const mostStreams = 20;

type One = { Params: { id: string } };
type Who = { userId: string; token: string };

/** What belongs to the users the owner added: adding them, sharing, and what they themselves see. */
export function userRoutes(
  routes: FastifyInstance,
  core: () => NetroBot,
  me: () => Scope,
  who: (request: FastifyRequest) => Promise<Who>,
) {
  // For the owner.

  routes.get('/api/users', async () => ({
    users: await core().users.list(me()),
    ownerName: (await core().users.givenName()) ?? '',
    mail: await core().mail.isConnected(me()),
  }));
  routes.put<{ Body: { name: string } }>(
    '/api/users/owner-name',
    body({ name }),
    async (request) => {
      await core().users.setOwnerName(me(), request.body.name);
      return {};
    },
  );
  routes.post<{ Body: { name: string; email: string } }>(
    '/api/users',
    body({ name, email: name }),
    async (request) => ({ id: await core().users.add(me(), request.body) }),
  );
  routes.delete<One>('/api/users/:id', async (request) => {
    await core().users.delete(me(), request.params.id);
    return {};
  });
  /** Makes a new invitation, for the owner to read and then to send or copy. */
  routes.post<One & { Body: { artefactId?: string } }>(
    '/api/users/:id/invitation',
    body({}, { artefactId: id }),
    async (request): Promise<Letter> => {
      const { artefactId } = request.body;
      const artefact = artefactId ? await core().artefacts.row(me(), artefactId) : undefined;
      const { user, token, ends } = await core().users.invite(me(), request.params.id);
      const owner = await core().users.ownerName();
      const until = new Date(ends).toLocaleDateString('en', { day: 'numeric', month: 'long' });
      const isNew = user.password === null;
      return {
        to: user.email,
        subject: !isNew
          ? 'Choose a new password for NetroBot'
          : artefact
            ? `${owner} shared "${artefact.name}" with you`
            : `${owner} invited you to NetroBot`,
        text: [
          `Hello ${user.name},`,
          !isNew
            ? 'You can choose a new password here:'
            : artefact
              ? `${owner} shared "${artefact.name}" with you in NetroBot. Choose a password here to open it:`
              : `${owner} invited you to NetroBot. Choose a password here:`,
          `${addressOf(request)}/#/join/${token}`,
          `The link works once, until ${until}. After that, sign in with ${user.email} and your password.`,
        ].join('\n\n'),
      };
    },
  );
  /** What tells someone who has a password that something is shared with them. */
  routes.get<One & { Querystring: { userId?: string } }>(
    '/api/artefacts/:id/letter',
    async (request): Promise<Letter> => {
      const artefact = await core().artefacts.row(me(), request.params.id);
      const all = await core().users.list(me());
      const user = all.find((one) => one.id === request.query.userId);
      if (!user) throw Object.assign(new Error('That user does not exist.'), { statusCode: 404 });
      const owner = await core().users.ownerName();
      return {
        to: user.email,
        subject: `${owner} shared "${artefact.name}" with you`,
        text: [
          `Hello ${user.name},`,
          `${owner} shared "${artefact.name}" with you in NetroBot. Open it here:`,
          `${addressOf(request)}/#/shared/${artefact.id}`,
          `Sign in with ${user.email} and your password.`,
        ].join('\n\n'),
      };
    },
  );
  routes.post<{ Body: Letter }>(
    '/api/mail',
    body({ to: name, subject: { type: 'string', minLength: 1, maxLength: 400 }, text }),
    async (request) => {
      const { to, ...letter } = request.body;
      await core().mail.send(me(), { ...letter, to: addressesIn(to) });
      return {};
    },
  );

  routes.get<One>('/api/artefacts/:id/shares', async (request) => ({
    ...(await core().shares.of(me(), request.params.id)),
    link: `${addressOf(request)}/#/shared/${request.params.id}`,
  }));
  routes.put<One & { Body: { paused: boolean } }>(
    '/api/artefacts/:id/shares',
    body({ paused: { type: 'boolean' } }),
    async (request) => {
      await core().shares.pause(me(), request.params.id, request.body.paused);
      return {};
    },
  );
  type Share = { Params: { id: string; userId: string } };
  routes.put<Share & { Body: { access: 'view' | 'comment'; ends?: string } }>(
    '/api/artefacts/:id/shares/:userId',
    body({ access }, { ends: { type: 'string', maxLength: 40 } }),
    async (request) => {
      await core().shares.set(me(), request.params.id, request.params.userId, request.body);
      return {};
    },
  );
  routes.delete<Share>('/api/artefacts/:id/shares/:userId', async (request) => {
    await core().shares.remove(me(), request.params.id, request.params.userId);
    return {};
  });

  // What changes while it is open.

  const streams = new Map<string, Set<() => void>>();
  routes.addHook('preClose', async () => {
    for (const all of streams.values()) for (const end of [...all]) end();
  });
  /** Goes on until the window is closed, or `isAllowed` says no. */
  function stream(
    reply: FastifyReply,
    artefactId: string,
    { userId, token, name }: Who & { name?: string },
    isAllowed: () => Promise<boolean>,
  ) {
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
    });
    reply.raw.flushHeaders();
    const send = (event: LiveEvent) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    const stillMay = async () =>
      (await core().session(token))?.userId === userId && (await isAllowed());
    const check = async (event?: LiveEvent) => {
      const may = await stillMay().catch(() => false);
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      if (!may) {
        send({ type: 'closed' });
        end();
      } else if (event) send(event);
      else reply.raw.write(': still here\n\n');
    };
    const unwatch = core().live.watch(artefactId, {
      ...(name !== undefined && { user: { id: userId, name } }),
      tell: (event) => void check(event),
    });
    const timer = setInterval(() => void check(), beat);
    const own = streams.get(userId) ?? new Set();
    const end = () => {
      clearInterval(timer);
      unwatch();
      own.delete(end);
      if (own.size === 0) streams.delete(userId);
      reply.raw.end();
    };
    // The one that has been open longest goes.
    if (own.size >= mostStreams) own.values().next().value?.();
    streams.set(userId, own.add(end));
    reply.raw.on('close', end);
  }
  routes.get<One>('/api/artefacts/:id/live', async (request, reply) => {
    const { id } = request.params;
    await core().artefacts.revision(me(), id);
    const isThere = () =>
      core()
        .artefacts.revision(me(), id)
        .then(() => true);
    stream(reply, id, await who(request), isThere);
  });

  // For the users. What they ask for is looked up with their own id, and never as the owner.

  routes.get('/api/who', async (request): Promise<WhoAmI> => {
    const { userId } = await who(request);
    const user = await core().users.find(userId);
    return user ? { owner: false, name: user.name, email: user.email } : { owner: true };
  });
  routes.get('/api/shared', async (request) => {
    const { userId } = await who(request);
    await core().users.seen(userId);
    return core().shares.list(userId);
  });
  routes.get<One>('/api/shared/:id', async (request) =>
    core().shares.get((await who(request)).userId, request.params.id),
  );
  routes.get<{ Params: { id: string; pictureId: string } }>(
    '/api/shared/:id/pictures/:pictureId',
    async (request, reply) => {
      const { id, pictureId } = request.params;
      const { userId } = await who(request);
      const { type, bytes } = await core().shares.picture(userId, id, pictureId);
      return reply.header('cache-control', 'private, no-store').type(type).send(Buffer.from(bytes));
    },
  );
  routes.get<One>('/api/shared/:id/comments', async (request) =>
    core().shares.comments((await who(request)).userId, request.params.id),
  );
  routes.post<One & { Body: { text: string; place?: CommentPlace; threadId?: string } }>(
    '/api/shared/:id/comments',
    {
      ...body({ text }, { threadId: id, place: commentPlace }),
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
          keyGenerator: async (request) => (await who(request)).userId,
        },
      },
    },
    async (request) =>
      core().shares.comment((await who(request)).userId, request.params.id, request.body),
  );
  routes.get<One>('/api/shared/:id/live', async (request, reply) => {
    const { id } = request.params;
    const now = await who(request);
    const user = await core().users.find(now.userId);
    const isAllowed = async () => (await core().shares.may(now.userId, id)) !== undefined;
    if (!user || !(await isAllowed())) {
      return reply.code(404).send({ message: 'This is not shared with you.' });
    }
    stream(reply, id, { ...now, name: user.name }, isAllowed);
  });
}
