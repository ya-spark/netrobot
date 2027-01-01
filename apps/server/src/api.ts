import { Readable } from 'node:stream';
import { readCookie, writeCookie } from '@netro-auth/core';
import type { SignInState } from '@netro-auth/core/pages';
import {
  type Agent,
  type BackupSettings,
  type Gateway,
  type Permission,
  type ToolEffect,
  type AskedValues,
  type Json,
  longestGroup,
  type MemoryItem,
  memoryOf,
  type Message,
  isPluginError,
  PluginFailure,
  type Price,
  type Rule,
  type Scope,
  type Skill,
  toFailure,
} from '@netro-runtime/contracts';
import type {
  AgentDraft,
  AppState,
  ChatView,
  Memories,
  Profile,
  ProviderModels,
  RunView,
  SentMessage,
  Sharing as Sharing_,
  Workflow,
} from '@netrobot/api';
import rateLimit from '@fastify/rate-limit';
import { isWorkflowTask, type NetroBot } from '@netrobot/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { artefactRoutes } from './artefacts.js';
import { Code, codeRoutes, type CodeOptions } from './code.js';
import { folderRoutes } from './folders.js';
import { libraryFolders, libraryRoutes } from './libraries.js';
import { pythonRoutes } from './python-tools.js';
import { isLocal, isShared, publicAddress } from './recovery.js';
import { shared, type Sharing } from './sharing.js';
import { isForUsers, userRoutes } from './users.js';

/** The one user, whose things these are. */
export const owner = { workspaceId: 'home', userId: 'owner' };

const largestFile = 20 * 1024 * 1024;

const statuses = {
  not_found: 404,
  invalid: 400,
  not_allowed: 403,
  needs_approval: 409,
  unavailable: 503,
  timeout: 504,
  failed: 500,
} as const;

/** Pictures a browser can show without running anything in them. */
const pictures = /^image\/(png|jpeg|gif|webp)$/;

const text = { type: 'string', minLength: 1, maxLength: 100_000 };
/** One that may be empty for now. */
const open = { type: 'string', maxLength: 100_000 };
const body = (required: string[], properties: object) => ({
  schema: { body: { type: 'object', required, properties, additionalProperties: false } },
});

type Params = { Params: { id: string } };

/** Named after the port, so that two copies on one computer do not sign each other out. */
const cookieName = ({ headers }: FastifyRequest) =>
  `netrobot_${/:(\d+)$/.exec(headers.host ?? '')?.[1] ?? '80'}`;

const cookie = (request: FastifyRequest) => readCookie(request.headers.cookie, cookieName(request));

const keep = (request: FastifyRequest, token: string) => {
  const open = publicAddress(request);
  const written = writeCookie(
    cookieName(request),
    token,
    open !== undefined || request.protocol === 'https' || shared in request.raw.socket,
  );
  // The rest of a public website must not be sent the cookie.
  return open ? written.replace('Path=/;', `Path=${open.pathname.replace(/\/?$/, '/')};`) : written;
};

/**
 * What the web app asks for. It answers only a browser on this computer, and only the owner
 * once signed in.
 */
export function api(
  server: FastifyInstance,
  core: () => NetroBot,
  version: string,
  sharing: () => Sharing | undefined = () => undefined,
  data?: { restore(file: string): Promise<{ lostKeys: boolean }> },
  netroCode: Partial<CodeOptions> = {},
  /** Where the tools that the owner writes are kept. */
  pluginData?: string,
) {
  const me = (): Scope => core().scopes.make(owner);
  const code = new Code({
    // The plugin that lets agents use it says where the program is.
    command: async () => {
      const forms = await core().pluginForms(me());
      const { values = {} } = forms.find(({ id }) => id === 'netro-code')?.settings ?? {};
      const { command } = values as { command?: unknown };
      return typeof command === 'string' && command.trim() !== '' ? command : 'netro';
    },
    ...netroCode,
  });
  server.addHook('onClose', () => code.stop());

  server.register(async (routes) => {
    // Only for the routes that ask for it.
    await routes.register(rateLimit, { global: false });
    routes.addHook('onRequest', async (request, reply) => {
      if (!isLocal(request) && !isShared(request)) {
        if (!publicAddress(request)) {
          return reply
            .code(403)
            .send({ message: 'NetroBot opens only on the computer it runs on.' });
        }
      }
      if (/^\/api\/(auth|oauth\/callback\?|hooks\/)/.test(request.url)) return;
      const session = await core().session(cookie(request));
      if (!session || session.mustChange) {
        return reply.code(401).send({ message: 'Sign in first.' });
      }
      // Whatever the other routes do, they do as the owner.
      if (session.userId !== owner.userId && !isForUsers(request.routeOptions.url)) {
        return reply.code(403).send({ message: 'Only the owner can open this.' });
      }
    });
    routes.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
      // Fastify's own, such as a body that does not fit the description.
      if (!isPluginError(error) && error.statusCode && error.statusCode < 500) {
        return reply.code(error.statusCode).send({ message: error.message });
      }
      const failure = toFailure(error);
      if (failure.code === 'failed') core().log('error', 'server', error.message);
      return reply.code(statuses[failure.code]).send({ message: failure.message });
    });
    routes.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
      done(null, payload);
    });

    routes.get('/api/auth', async (request): Promise<SignInState> => {
      const session = await core().session(cookie(request));
      // It has the standard password, so only this computer shows it.
      const hint = session || !isLocal(request) ? undefined : await core().signInHint();
      return {
        signedIn: session !== undefined,
        mustChange: session?.mustChange === true,
        ...(hint && { hint }),
      };
    });
    const secret = { type: 'string', maxLength: 200 };
    const refuse = (reply: FastifyReply, result: { refused: string; retryAfter?: number }) => {
      if (result.retryAfter) reply.header('retry-after', result.retryAfter);
      return reply.code(result.retryAfter ? 429 : 401).send({ message: result.refused });
    };
    routes.post<{ Body: { username?: string; password: string } }>(
      '/api/auth/sign-in',
      {
        ...body(['password'], { username: secret, password: secret }),
        config: {
          // Trying many names costs time, whether they exist or not. The owner is never slowed.
          rateLimit: {
            hook: 'preHandler',
            max: 30,
            timeWindow: '1 minute',
            allowList: ({ body }) =>
              !(body as { username?: string } | undefined)?.username?.includes('@'),
            // The proxy on this computer adds the one it talks to at the end.
            keyGenerator: ({ ip, headers }) =>
              String(headers['x-forwarded-for'] ?? ip)
                .split(',')
                .at(-1)!
                .trim(),
          },
        },
      },
      async (request, reply) => {
        const { username = '', password } = request.body;
        // The owner's own name has no "@", so neither can ever be taken for the other.
        if (username.includes('@')) {
          const result = await core().users.signIn({ username, password });
          if ('refused' in result) return refuse(reply, result);
          const token = await core().newSession(result.userId);
          reply.header('set-cookie', keep(request, token));
          return {};
        }
        const result = await core().signIn(request.body);
        if ('refused' in result) return refuse(reply, result);
        reply.header('set-cookie', keep(request, result.token));
        return {};
      },
    );
    /** Who an invitation is for, and with a password, accepts it. */
    routes.post<{ Body: { token: string; password?: string } }>(
      '/api/auth/invitation',
      body(['token'], { token: secret, password: secret }),
      async (request, reply) => {
        const { token, password } = request.body;
        const { name, email } = await core().users.invited(token);
        if (password !== undefined) {
          const userId = await core().users.accept(token, password);
          reply.header('set-cookie', keep(request, await core().newSession(userId)));
        }
        return { name, email, from: await core().users.ownerName() };
      },
    );
    routes.post('/api/auth/sign-out', async (request, reply) => {
      await core().signOut(cookie(request));
      reply.header('set-cookie', keep(request, ''));
      return {};
    });
    /** Asks for the password now, so that an open browser is not enough to change it. */
    routes.post<{ Body: { current?: string; password: string } }>(
      '/api/auth/password',
      body(['password'], { current: secret, password: secret }),
      async (request, reply) => {
        const session = await core().session(cookie(request));
        if (!session) return reply.code(401).send({ message: 'Sign in first.' });
        if (session.userId !== owner.userId) {
          const { current = '', password } = request.body;
          const result = await core().users.changePassword(session.userId, current, password);
          if ('refused' in result) return refuse(reply, result);
          const token = await core().newSession(session.userId);
          reply.header('set-cookie', keep(request, token));
          return {};
        }
        // Otherwise it was typed a moment ago.
        if (!session.mustChange) {
          const result = await core().signIn({ password: request.body.current ?? '' });
          if ('refused' in result) return refuse(reply, result);
        }
        const scope = core().scopes.make({ ...owner, userId: session.userId });
        await core().changePassword(scope, request.body.password);
        const token = await core().newSession(session.userId);
        reply.header('set-cookie', keep(request, token));
        // Shown once. It opens the recovery page if the sign-in itself ever breaks.
        const { recovery } = core();
        return (await recovery.hasCode()) ? {} : { recoveryCode: await recovery.newCode() };
      },
    );
    routes.post<{ Body: { pluginId: string; timeZone?: string } }>(
      '/api/setup',
      body(['pluginId'], { pluginId: text, timeZone: text }),
      async ({ body: { pluginId, timeZone } }) => ({
        model: await core().finishSetup(me(), pluginId, timeZone),
      }),
    );

    /** Gives the owner the tools in Python that are there from the start. */
    let prepareTools = async () => {};
    routes.get('/api/state', async (): Promise<AppState> => {
      prepareTools().catch((error: unknown) =>
        core().log('warn', 'server', 'The custom tools are not ready', { reason: String(error) }),
      );
      const listed = await (await core().plugins.use('agents')).list(me());
      // The main assistant is first, so chat opens on it.
      const main = await core().main.id(me().workspaceId);
      const agents = [...listed].sort((a, b) => Number(b.id === main) - Number(a.id === main));
      const { total, cap } = await core().costs.summary(me());
      return {
        version,
        paused: core().isPaused(me()),
        codeAsks: code.asks(),
        agents,
        ...(main !== undefined && listed.some(({ id }) => id === main) && { mainId: main }),
        working: await core().working(me()),
        unseen: {
          ...(await core().scheduler.unseen(me())),
          chats: await core().pastChats.unseen(me()),
        },
        setup: await core().needsSetup(me()),
        intro: await core().intro.open(me()),
        ...(cap !== null && total >= cap * 0.8 && { nearCap: { spent: total, cap } }),
      };
    });

    routes.get('/api/models', async (): Promise<ProviderModels[]> => {
      const forms = await core().pluginForms(me());
      return Promise.all(
        forms
          .filter(({ type, state }) => type === 'models' && state === 'active')
          .map(async ({ id, name }) => {
            try {
              const plugin = await core().plugins.use('models', id);
              const models = await core().costs.meter(id, plugin).list(me());
              return { pluginId: id, name, models };
            } catch (error) {
              return { pluginId: id, name, models: [], problem: toFailure(error).message };
            }
          }),
      );
    });

    const fields = {
      name: { type: 'string', minLength: 1, maxLength: 60 },
      role: { type: 'string', maxLength: 200 },
      avatar: { type: 'string', maxLength: 8 },
      // An agent that came with skills has their text in here too.
      instructions: { type: 'string', maxLength: 200_000 },
      gatewayIds: { type: 'array', maxItems: 50, items: text },
      skillIds: { type: 'array', maxItems: 50, items: text },
      memoryIds: { type: 'array', maxItems: 100, items: text },
      model: {
        type: 'object',
        required: ['pluginId', 'model'],
        properties: { pluginId: text, model: text },
        additionalProperties: false,
      },
    };
    const agents = () => core().plugins.use('agents');
    routes.get('/api/templates', async () =>
      // Netro is always there already.
      (await (await agents()).templates(me())).filter(
        ({ templateId }) => templateId !== 'assistant',
      ),
    );
    const chosenSettings = {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        required: ['label', 'value'],
        additionalProperties: false,
        properties: {
          label: { type: 'string', minLength: 1, maxLength: 60 },
          value: { type: 'string', maxLength: 1000 },
        },
      },
    };
    const chosenModel = {
      type: 'object',
      required: ['pluginId', 'model'],
      additionalProperties: false,
      properties: { pluginId: text, model: text },
    };
    /** Makes an agent with all that was chosen for it. */
    routes.post<{ Body: AgentDraft }>(
      '/api/agents',
      body(['name', 'model'], {
        name: { type: 'string', minLength: 1, maxLength: 60 },
        role: { type: 'string', maxLength: 200, default: '' },
        avatar: { type: 'string', maxLength: 16 },
        instructions: { type: 'string', maxLength: 200_000, default: '' },
        model: chosenModel,
        gatewayIds: { type: 'array', maxItems: 50, items: text, default: [] },
        libraryIds: { type: 'array', maxItems: 200, items: text, default: [] },
        libraryFolders,
        artefacts: { enum: ['read', 'write'] },
        memoryIds: { type: 'array', maxItems: 200, items: text, default: ['own', 'shared'] },
        newMemory: { type: 'string', maxLength: 60 },
        settings: chosenSettings,
        schedule: {
          type: 'object',
          required: ['cron', 'task', 'timeZone'],
          additionalProperties: false,
          properties: { cron: text, task: text, timeZone: text },
        },
      }),
      (request) => core().newAgents.make(me(), request.body),
    );
    // Both cost money with most models.
    const some = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
    routes.post<{ Body: { wish: string } }>(
      '/api/agents/draft',
      { ...some, ...body(['wish'], { wish: { type: 'string', minLength: 1, maxLength: 5000 } }) },
      (request) => core().newAgents.draft(me(), request.body.wish),
    );
    type Said = { from: 'person' | 'agent'; text: string };
    type Trial = Pick<AgentDraft, 'instructions' | 'settings' | 'model'> & { messages: Said[] };
    routes.post<{ Body: Trial }>(
      '/api/agents/try',
      {
        ...some,
        ...body(['instructions', 'model', 'messages'], {
          model: chosenModel,
          instructions: { type: 'string', maxLength: 200_000 },
          settings: chosenSettings,
          messages: {
            type: 'array',
            minItems: 1,
            maxItems: 40,
            items: {
              type: 'object',
              required: ['from', 'text'],
              additionalProperties: false,
              properties: {
                from: { enum: ['person', 'agent'] },
                text: { type: 'string', maxLength: 50_000 },
              },
            },
          },
        }),
      },
      async (request) => ({
        text: await core().newAgents.try(me(), request.body, request.body.messages),
      }),
    );
    routes.patch<Params & { Body: Partial<Omit<Agent, 'id'>> }>(
      '/api/agents/:id',
      body([], fields),
      async (request) => core().team.update(me(), request.params.id, request.body),
    );
    routes.delete<Params>('/api/agents/:id', async (request) => {
      await core().team.delete(me(), request.params.id);
      return {};
    });

    routes.get<{ Querystring: { agentId: string; after?: string } }>('/api/chats', (request) =>
      core().pastChats.list(me(), request.query.agentId, request.query.after),
    );
    routes.get<Params>('/api/chats/:id', async (request): Promise<ChatView> => {
      const { id } = request.params;
      const messages: Message[] = [];
      let after: string | undefined;
      do {
        const page = await core().chats.messages(me(), id, after);
        messages.push(...page.items);
        after = page.next;
      } while (after !== undefined);
      const intro = await core().intro.step(me(), id);
      const run = await core().scheduler.one(me(), { chatId: id });
      return {
        messages,
        jobs: await core().jobs.inChat(me(), id),
        trails: await core().trails.inChat(me().workspaceId, id),
        files: await core().chatFiles.inChat(me(), id),
        ...(intro && { intro }),
        ...(run && { run }),
      };
    });
    routes.post<Params>('/api/chats/:id/seen', async (request) => {
      const { id: chatId } = request.params;
      await core().pastChats.see(me(), chatId);
      await core().scheduler.see(me(), { chatId });
      return {};
    });
    routes.delete<Params>('/api/chats/:id', async (request) => {
      for (const { job } of await core().jobs.inChat(me(), request.params.id)) {
        await core().jobs.stop(me(), job.id);
      }
      await core().chats.delete(me(), request.params.id);
      return {};
    });

    routes.post<Params & { Body: { chatId?: string; text: string; files?: string[] } }>(
      '/api/agents/:id/messages',
      body(['text'], {
        chatId: text,
        text,
        files: { type: 'array', maxItems: 10, items: text },
      }),
      async (request): Promise<SentMessage> => {
        const agent = await (await agents()).get(me(), request.params.id);
        if (!agent)
          throw Object.assign(new Error('That agent does not exist.'), { statusCode: 404 });
        const job = await core().jobs.send(me(), { agentId: agent.id, ...request.body });
        await core().pastChats.carryOn(me(), job.chatId);
        return { jobId: job.id, chatId: job.chatId };
      },
    );

    routes.get<Params>('/api/jobs/:id/events', async (request, reply) => {
      const { id } = request.params;
      const steps = await core().jobs.watch(me(), id);
      reply.hijack();
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      reply.raw.flushHeaders();
      const send = (event: object) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      try {
        for await (const step of steps) {
          if (reply.raw.destroyed) return;
          send(step);
        }
        send({ type: 'ended', status: await core().jobs.status(me(), id) });
      } catch (error) {
        send({ type: 'error', message: toFailure(error).message });
      } finally {
        reply.raw.end();
      }
    });
    for (const action of ['stop', 'retry', 'pause', 'resume'] as const) {
      routes.post<Params>(`/api/jobs/:id/${action}`, async (request) => {
        await core().jobs[action](me(), request.params.id);
        return {};
      });
    }
    routes.post<Params & { Body: { text: string } }>(
      '/api/jobs/:id/redirect',
      body(['text'], { text }),
      async (request) => {
        const { id } = request.params;
        await core().jobs.redirect(me(), id, request.body.text);
        const chat = (await core().scheduler.one(me(), { jobId: id }))?.chat;
        if (chat) await core().pastChats.carryOn(me(), chat.chatId);
        return {};
      },
    );

    /** Answers the same message again. */
    routes.post<Params>('/api/jobs/:id/again', async (request) => {
      const { id, chatId } = await core().jobs.again(me(), request.params.id);
      await core().pastChats.carryOn(me(), chatId);
      return { jobId: id };
    });

    const gateways = () => core().plugins.use('gateways');
    type Entry = { pluginId: string; signInId?: string; keys?: Record<string, string> };
    routes.put<{ Body: { id?: string; name: string; tools: Entry[] } }>(
      '/api/gateways',
      body(['name', 'tools'], {
        id: text,
        name: { type: 'string', minLength: 1, maxLength: 60 },
        tools: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            required: ['pluginId'],
            additionalProperties: false,
            properties: {
              pluginId: text,
              signInId: text,
              keys: { type: 'object', additionalProperties: { type: 'string' } },
            },
          },
        },
      }),
      async (request): Promise<Gateway> => {
        const { id, name, tools } = request.body;
        const kept: Gateway['tools'] = [];
        for (const { pluginId, signInId, keys } of tools) {
          // New keys are a new account. Without any, the one before stays.
          const account =
            keys && Object.keys(keys).length > 0
              ? await core().connections.signIn(me(), pluginId, keys)
              : signInId;
          kept.push({ pluginId, ...(account !== undefined && { signInId: account }) });
        }
        const saved = await (await gateways()).save(me(), { ...(id && { id }), name, tools: kept });
        await core().connections.tidy(me());
        return saved;
      },
    );
    routes.delete<Params>('/api/gateways/:id', async (request) => {
      await core().gateways.delete(me(), request.params.id);
      await core().connections.tidy(me());
      return {};
    });

    /** The kinds of gateways that someone else makes, such as n8n. */
    routes.get('/api/other-gateways', () => core().connections.others());
    type Other = { otherGateway: string; name: string; url: string; agentIds: string[] };
    routes.post<{ Body: Other }>(
      '/api/other-gateways',
      body(['otherGateway', 'name', 'url', 'agentIds'], {
        otherGateway: text,
        name: { type: 'string', minLength: 1, maxLength: 60 },
        url: { type: 'string', minLength: 1, maxLength: 2000 },
        agentIds: { type: 'array', maxItems: 100, items: text },
      }),
      (request) => core().gateways.addOther(me(), request.body),
    );

    routes.post<{ Body: { name: string; command?: string; args?: string[]; url?: string } }>(
      '/api/servers',
      body(['name'], {
        name: { type: 'string', minLength: 1, maxLength: 60 },
        command: text,
        args: { type: 'array', maxItems: 100, items: { type: 'string' } },
        url: { type: 'string', pattern: '^https?://' },
      }),
      async (request) => {
        const { name, command, args = [], url } = request.body;
        if ((command === undefined) === (url === undefined)) {
          throw Object.assign(new Error('Give either a command or an address.'), {
            statusCode: 400,
          });
        }
        const server = url === undefined ? { name, command: command!, args } : { name, url };
        return { id: await core().connections.add(me(), server) };
      },
    );
    routes.put<Params & { Body: { file: string } }>(
      '/api/servers/:id/key',
      body(['file'], { file: { type: 'string', maxLength: 10_000 } }),
      async (request) => {
        await core().connections.setClient(me(), request.params.id, request.body.file);
        return {};
      },
    );
    routes.put<Params & { Body: { key: string } }>(
      '/api/servers/:id/account-key',
      body(['key'], { key: { type: 'string', minLength: 1, maxLength: 500 } }),
      async (request) => {
        await core().connections.setKey(me(), request.params.id, request.body.key);
        return {};
      },
    );
    routes.put<Params & { Body: { id: string; secret?: string } }>(
      '/api/servers/:id/app',
      body(['id'], {
        id: { type: 'string', minLength: 1, maxLength: 500 },
        secret: { type: 'string', maxLength: 500 },
      }),
      async (request) => {
        const { id, secret } = request.body;
        await core().connections.setApp(me(), request.params.id, id, secret);
        return {};
      },
    );
    type InGateway = Params & { Querystring: { gatewayId?: string } };
    // Each one waits in memory for the provider's answer.
    const fewSignIns = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
    routes.post<InGateway>('/api/servers/:id/sign-in', fewSignIns, async (request) => {
      // Providers send people back to this computer or the public address, not to the home network.
      const open = publicAddress(request);
      if (!open) onThisComputer(request);
      const at = open ? open.href.replace(/\/$/, '') : `http://${request.headers.host}`;
      const back = `${at}/api/oauth/callback`;
      const { id } = request.params;
      const { gatewayId } = request.query;
      return { url: await core().connections.authorize(me(), id, back, gatewayId) };
    });
    /** The chats and memories that came from this server. */
    routes.get<Params>('/api/servers/:id/saved', async (request) => {
      const { chats, memories } = await core().origins.saved(me(), request.params.id);
      return { chats: chats.map(({ title }) => title), memories: memories.map(({ text }) => text) };
    });
    routes.post<InGateway & { Body: { forget?: boolean } | undefined }>(
      '/api/servers/:id/disconnect',
      {
        schema: { body: { type: ['object', 'null'], properties: { forget: { type: 'boolean' } } } },
      },
      async (request) => {
        const { id } = request.params;
        // First, so that nothing more comes in while the rest is deleted.
        await core().connections.disconnect(me(), id, request.query.gatewayId);
        if (request.body?.forget) {
          await core().workflows.forget(me(), id);
          await core().origins.forget(me(), id);
        }
        return {};
      },
    );
    /**
     * Where the provider sends the person back. The sign-in cookie is not sent on the way from
     * another website, so this trusts only the one-time value that a signed-in person was given.
     */
    routes.get<{ Querystring: { state?: string; code?: string; iss?: string } }>(
      '/api/oauth/callback',
      async (request, reply) => {
        const { state = '', code, iss } = request.query;
        const under = publicAddress(request)?.pathname.replace(/\/$/, '') ?? '';
        // Without a code, the person said no.
        if (!code) return reply.redirect(`${under}/#/gateways/sign-in-refused`);
        try {
          await core().connections.finish(state, code, iss);
        } catch (error) {
          const { code: why, message } = toFailure(error);
          core().log('warn', 'server', 'A sign-in did not finish', { reason: message });
          // The app has the words, so that a link cannot put its own on the screen.
          const outcome = why === 'unavailable' ? 'unreachable' : 'failed';
          return reply.redirect(`${under}/#/gateways/sign-in-${outcome}`);
        }
        return reply.redirect(`${under}/#/gateways`);
      },
    );

    routes.delete<Params>('/api/servers/:id', async (request) => {
      await core().gateways.removeServer(me(), request.params.id);
      return {};
    });

    const memory = () => core().plugins.use('memory');
    async function remembered(): Promise<MemoryItem[]> {
      const items: MemoryItem[] = [];
      let after: string | undefined;
      do {
        const page = await (await memory()).list(me(), { ...(after !== undefined && { after }) });
        items.push(...page.items);
        after = page.next;
      } while (after !== undefined);
      return items.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    }
    routes.get('/api/memories', async (): Promise<Memories> => {
      const { learner, memories } = core();
      await memories.adopt(me(), 'Deleted agent');
      await core().team.share(me());
      await core().profile.gather();
      const topics = await core().topics.all(owner.workspaceId);
      const items = await remembered();
      const corrected = new Set(items.map(({ corrects }) => corrects));
      return {
        // One that was corrected is no longer used, so it is not shown.
        items: items.filter(({ id }) => !corrected.has(id)),
        places: (await memories.list(me())).map((place) => {
          const own = topics[place.id];
          return { ...place, ...(own && { topics: own }) };
        }),
        waiting: await learner.waiting(me()),
        learning: await learner.learning(owner.workspaceId),
      };
    });
    routes.patch<Params & { Body: { text: string; group?: string; memoryId?: string } }>(
      '/api/memories/:id',
      body(['text'], { text, group: { type: 'string', maxLength: longestGroup }, memoryId: text }),
      async ({ params, body: { text, group, memoryId } }) => {
        const changed = await (await memory()).update(me(), params.id, text, group?.trim());
        if (memoryId === undefined || memoryId === memoryOf(changed)) return changed;
        await core().memories.move(me(), params.id, memoryId);
        return { ...changed, ...(await core().memories.place(me(), memoryId)) };
      },
    );
    type NewItem = { memoryId: string; text: string; group?: string };
    /** Something the person writes into a memory themselves. */
    routes.post<{ Body: NewItem }>(
      '/api/memories',
      body(['memoryId', 'text'], {
        memoryId: text,
        text,
        group: { type: 'string', maxLength: longestGroup },
      }),
      async ({ body: { memoryId, text, group } }) => {
        if (text.trim() === '') throw new PluginFailure('invalid', 'Write something first.');
        return (await memory()).save(me(), {
          ...(await core().memories.place(me(), memoryId)),
          text: text.trim(),
          ...(group?.trim() && { group: group.trim() }),
          source: { type: 'person', id: me().userId! },
          sensitive: false,
        });
      },
    );
    const placeName = body(['name'], {
      name: { type: 'string', minLength: 1, maxLength: 60 },
      inTopics: { type: 'boolean' },
    });
    routes.post<{ Body: { name: string; inTopics?: boolean } }>(
      '/api/memories/places',
      placeName,
      async ({ body: { name, inTopics } }) => {
        const id = await core().team.addMemory(me(), name);
        if (inTopics) await core().topics.sort(me(), id, true);
        return { id };
      },
    );
    routes.put<Params & { Body: { inTopics: boolean } }>(
      '/api/memories/places/:id/kind',
      body(['inTopics'], { inTopics: { type: 'boolean' } }),
      async (request) => {
        await core().topics.sort(me(), request.params.id, request.body.inTopics);
        return {};
      },
    );
    const topic = { type: 'string', minLength: 1, maxLength: 200 };
    routes.post<Params & { Body: { topic: string } }>(
      '/api/memories/places/:id/topics',
      body(['topic'], { topic }),
      async (request) => ({
        topic: await core().topics.add(me(), request.params.id, request.body.topic),
      }),
    );
    routes.patch<Params & { Body: { from: string; to: string } }>(
      '/api/memories/places/:id/topics',
      body(['from', 'to'], { from: topic, to: topic }),
      async ({ params, body: { from, to } }) => ({
        topic: await core().topics.rename(me(), params.id, from, to),
      }),
    );
    routes.delete<Params & { Querystring: { topic?: string } }>(
      '/api/memories/places/:id/topics',
      async (request) => {
        await core().topics.delete(me(), request.params.id, request.query.topic ?? '');
        return {};
      },
    );
    routes.patch<Params & { Body: { name: string } }>(
      '/api/memories/places/:id',
      placeName,
      async (request) => {
        await core().memories.rename(me(), request.params.id, request.body.name);
        return {};
      },
    );
    routes.put<Params & { Body: { agentIds: string[] } }>(
      '/api/memories/places/:id/agents',
      body(['agentIds'], { agentIds: { type: 'array', maxItems: 1000, items: text } }),
      async (request) => {
        await core().team.assign(me(), request.params.id, request.body.agentIds);
        return {};
      },
    );
    routes.delete<Params>('/api/memories/places/:id', async (request) => {
      await core().memories.delete(me(), request.params.id);
      await core().topics.forget(me(), request.params.id);
      return {};
    });
    routes.delete<Params>('/api/memories/:id', async (request) => {
      await (await memory()).delete(me(), request.params.id);
      return {};
    });
    routes.post<Params & { Body: { save: boolean } }>(
      '/api/memories/waiting/:id',
      body(['save'], { save: { type: 'boolean' } }),
      async (request) => {
        await core().learner.answer(me(), request.params.id, request.body.save);
        return {};
      },
    );
    routes.put<{ Body: { learning: boolean } }>(
      '/api/memories/learning',
      body(['learning'], { learning: { type: 'boolean' } }),
      async (request) => {
        await core().learner.setLearning(me(), request.body.learning);
        return {};
      },
    );
    /** As a text anyone can read, or as data another copy of NetroBot can take in. */
    routes.get<{ Querystring: { as?: string } }>('/api/memories/export', async (request, reply) => {
      const items = await remembered();
      const plain = request.query.as === 'text';
      reply.header(
        'content-disposition',
        `attachment; filename="memories.${plain ? 'txt' : 'json'}"`,
      );
      if (!plain) return reply.send(items);
      const lines = items.map(
        ({ text, group, savedAt }) =>
          `- ${text} (${group ? `${group}, ` : ''}saved ${savedAt.slice(0, 10)})`,
      );
      return reply.type('text/plain; charset=utf-8').send(lines.join('\n') + '\n');
    });
    const short = { type: 'string', minLength: 1, maxLength: 200 };
    routes.post<{ Body: MemoryItem[] }>(
      '/api/memories/import',
      {
        schema: {
          body: {
            type: 'array',
            maxItems: 10_000,
            items: {
              type: 'object',
              required: ['id', 'text', 'layer', 'ownerId', 'source', 'sensitive', 'savedAt'],
              additionalProperties: false,
              properties: {
                id: short,
                text,
                layer: { enum: ['user', 'agent', 'named', 'team', 'project'] },
                ownerId: short,
                source: {
                  type: 'object',
                  required: ['type', 'id'],
                  properties: { type: short, id: short },
                },
                corrects: short,
                group: { type: 'string', maxLength: longestGroup },
                sensitive: { type: 'boolean' },
                savedAt: short,
              },
            },
          },
        },
      },
      async (request) => {
        async function* each() {
          yield* request.body;
        }
        const moved = await (await memory()).import(me(), each());
        await core().memories.adopt(me(), 'Imported');
        return moved;
      },
    );

    const choice = {
      type: 'object',
      required: ['agentId', 'action', 'only'],
      additionalProperties: false,
      properties: {
        agentId: text,
        action: {
          anyOf: [
            text,
            {
              type: 'object',
              required: ['effect'],
              additionalProperties: false,
              properties: {
                effect: {
                  enum: [
                    'read',
                    'draft',
                    'change',
                    'send',
                    'post',
                    'spend',
                    'delete',
                    'erase',
                    'run',
                  ],
                },
              },
            },
          ],
        },
        only: {
          type: 'object',
          additionalProperties: { type: 'array', items: { type: 'string' } },
        },
        until: { type: 'string', format: 'date-time' },
      },
    };
    type Choice = Pick<Permission, 'agentId' | 'action' | 'only' | 'until'>;

    routes.get('/api/approvals', () => core().rules.waiting(me()));
    routes.post<Params & { Body: { answer: 'allow' | 'deny'; keep?: Choice; edited?: unknown } }>(
      '/api/approvals/:id',
      body(['answer'], { answer: { enum: ['allow', 'deny'] }, keep: choice, edited: {} }),
      async (request) => {
        const { answer, keep, edited } = request.body;
        await core().rules.answer(me(), request.params.id, answer, keep, edited as Json);
        return {};
      },
    );

    // What a service asks in the middle of a call. Without values, the answer is no.
    routes.get('/api/questions', async () => core().questions.waiting(me()));
    routes.post<Params & { Body: { values?: AskedValues } }>(
      '/api/questions/:id',
      body([], { values: { type: 'object' } }),
      async (request) => {
        core().questions.answer(me(), request.params.id, request.body.values);
        return {};
      },
    );

    libraryRoutes(routes, core, me);
    artefactRoutes(routes, core, me);
    userRoutes(routes, core, me, async (request) => {
      const token = cookie(request);
      // The hook has looked already, but it may have ended since.
      const session = await core().session(token);
      if (!session) throw Object.assign(new Error('Sign in first.'), { statusCode: 401 });
      return { userId: session.userId, token };
    });
    folderRoutes(routes, core, me);
    codeRoutes(routes, code, core, me);
    if (pluginData !== undefined) prepareTools = pythonRoutes(routes, core, me, () => pluginData);

    routes.get('/api/skills', async () => await agents().then((a) => a.skills(me())));
    routes.post<{ Body: { link?: string; name?: string; file?: string } }>(
      '/api/skills/read',
      {
        bodyLimit: 8 * 1024 * 1024,
        ...body([], {
          link: { type: 'string', maxLength: 2000 },
          name: { type: 'string', maxLength: 300 },
          file: { type: 'string' },
        }),
      },
      async (request) => {
        const { link, name = '', file } = request.body;
        if (link !== undefined) return core().skills.fromLink(me(), link);
        return core().skills.fromFile(me(), name, Buffer.from(file ?? '', 'base64'));
      },
    );
    type NewSkill = Pick<Skill, 'name' | 'description' | 'text' | 'files'> & { id?: string };
    routes.put<{
      Body: { skill: NewSkill; on: boolean; from?: 'person' | 'community' };
    }>(
      '/api/skills',
      {
        bodyLimit: 2 * 1024 * 1024,
        ...body(['skill', 'on'], {
          skill: {
            type: 'object',
            required: ['name', 'description', 'text', 'files'],
            additionalProperties: false,
            properties: {
              id: text,
              name: { type: 'string', minLength: 1, maxLength: 100 },
              description: { type: 'string', maxLength: 500 },
              text: { type: 'string', minLength: 1, maxLength: 200_000 },
              files: {
                type: 'array',
                maxItems: 100,
                items: {
                  type: 'object',
                  required: ['path'],
                  additionalProperties: false,
                  properties: { path: text, text: { type: 'string' } },
                },
              },
            },
          },
          /** Whether Netro uses it. */
          on: { type: 'boolean' },
          from: { enum: ['person', 'community'] },
        }),
      },
      async (request) => {
        const { skill, on, from } = request.body;
        const main = await core().main.id(me().workspaceId);
        const agentIds = on && main !== undefined ? [main] : [];
        return { id: await core().skills.add(me(), skill, agentIds, from) };
      },
    );
    routes.delete<Params>('/api/skills/:id', async (request) => {
      await core().skills.delete(me(), request.params.id);
      return {};
    });

    routes.post<{ Body: { link?: string; name?: string; file?: string } }>(
      '/api/packs/read',
      {
        bodyLimit: 8 * 1024 * 1024,
        ...body([], {
          link: { type: 'string', maxLength: 2000 },
          name: { type: 'string', maxLength: 300 },
          file: { type: 'string' },
        }),
      },
      async (request) => {
        const { link, name = '', file } = request.body;
        if (link !== undefined) return core().packs.fromLink(me(), link);
        return core().packs.fromFile(me(), name, Buffer.from(file ?? '', 'base64'));
      },
    );
    /** Agents that come with NetroBot, for anyone to add. */
    routes.get('/api/catalogue', () => core().packs.catalogue(me()));
    routes.get<Params>('/api/agents/:id/pack', async (request) => {
      const { name, zip, files } = await core().packs.save(me(), request.params.id);
      return { name, zip: Buffer.from(zip).toString('base64'), files };
    });

    routes.get('/api/schedules', () => core().scheduler.list(me()));
    routes.get<Params & { Querystring: { after?: string } }>('/api/schedules/:id/runs', (request) =>
      core().scheduler.runs(me(), request.params.id, request.query.after),
    );
    routes.post<Params & { Body: { paused: boolean } }>(
      '/api/schedules/:id/paused',
      body(['paused'], { paused: { type: 'boolean' } }),
      async (request) => {
        await core().scheduler.pause(me(), request.params.id, request.body.paused);
        return {};
      },
    );
    routes.get<Params>('/api/runs/:id', async (request): Promise<RunView> => {
      const run = await core().scheduler.one(me(), { id: request.params.id });
      if (!run) throw Object.assign(new Error('That run does not exist.'), { statusCode: 404 });
      const workflow = run.workflowRunId && (await core().workflows.one(me(), run.workflowRunId));
      return { run, ...(workflow && { workflow }) };
    });
    routes.post<Params>('/api/runs/:id/seen', async (request) => {
      await core().scheduler.see(me(), { id: request.params.id });
      return {};
    });
    /** "Mark all as seen". */
    routes.post('/api/runs/seen', async () => {
      await core().scheduler.see(me(), 'all');
      return {};
    });
    /** One of several forms. What else is allowed is said beside them, once for all. */
    const kind = (type: string, ...needs: string[]) => ({
      required: ['type', ...needs],
      properties: { type: { const: type } },
    });
    type NewRule = Omit<Rule, 'id'> & { id?: string };
    routes.put<{ Body: NewRule & { newKey?: boolean; alert?: string | null } }>(
      '/api/schedules',
      body(['name', 'on', 'start', 'paused'], {
        id: text,
        name: { type: 'string', minLength: 1, maxLength: 60 },
        paused: { type: 'boolean' },
        on: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: text,
            cron: text,
            timeZone: text,
            settings: {
              type: 'object',
              required: ['agentId'],
              additionalProperties: false,
              properties: {
                agentId: text,
                if: { type: 'string', maxLength: 1000 },
                query: { type: 'string', maxLength: 500 },
              },
            },
          },
          oneOf: [
            kind('time', 'cron', 'timeZone'),
            kind('mail', 'settings'),
            kind('web', 'settings'),
          ],
        },
        newKey: { type: 'boolean' },
        alert: { type: ['string', 'null'], maxLength: 100 },
        start: {
          type: 'object',
          additionalProperties: false,
          properties: { type: text, agentId: text, text, workflowId: text },
          oneOf: [kind('agent', 'agentId', 'text'), kind('workflow', 'workflowId')],
        },
      }),
      async (request) => {
        const { newKey, alert, ...rule } = request.body;
        const saved = await core().happenings.save(me(), rule, newKey);
        if (alert !== undefined) await core().scheduler.setAlert(me(), saved.id, alert);
        return saved;
      },
    );
    routes.post<Params>('/api/schedules/:id/run', async (request) => {
      return { runId: await core().scheduler.run(me(), request.params.id) };
    });
    routes.delete<Params>('/api/schedules/:id', async (request) => {
      await core().happenings.delete(me(), request.params.id);
      return {};
    });
    /** For other programs. The key of the address stands in for signing in. */
    await routes.register(async (hooks) => {
      hooks.removeAllContentTypeParsers();
      hooks.addContentTypeParser('*', { parseAs: 'string' }, (_request, content, done) => {
        done(null, content);
      });
      const often = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
      hooks.post<Params & { Body: string | undefined }>(
        '/api/hooks/:id',
        often,
        async (request, reply) => {
          const { headers, params } = request;
          const one = (name: string) => [headers[name]].flat()[0];
          const key = /^Bearer (.+)$/i.exec(headers.authorization ?? '')?.[1];
          // The names that programs give the id of an event, so that one sent twice counts once.
          const id =
            one('idempotency-key') ??
            one('webhook-id') ??
            one('x-github-delivery') ??
            one('x-event-id');
          await core().happenings.receive(
            params.id,
            key ?? one('x-netrobot-key') ?? '',
            request.body ?? '',
            id,
          );
          return reply.code(202).send({});
        },
      );
    });

    routes.get('/api/workflows', () => core().workflows.rows(me()));
    routes.get<Params>('/api/workflows/:id', (request) =>
      core().workflows.page(me(), request.params.id),
    );
    routes.get<Params>('/api/workflows/runs/:id', async (request) => {
      const run = await core().workflows.one(me(), request.params.id);
      if (!run) throw new PluginFailure('not_found', 'That run does not exist.');
      return run;
    });
    routes.put<{ Body: Omit<Workflow, 'id'> & { id?: string } }>(
      '/api/workflows',
      body(['name', 'steps'], {
        id: text,
        // A workflow is kept as it is drawn, so anything in it can still be empty.
        name: { type: 'string', maxLength: 60 },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              type: text,
              agentId: open,
              text: open,
              tool: open,
              input: { type: 'object' },
              id: { type: 'string', pattern: '^[\\w-]{1,60}$' },
              ...{ next: text, yes: text, no: text },
              at: {
                type: 'object',
                required: ['x', 'y'],
                additionalProperties: false,
                properties: { x: { type: 'number' }, y: { type: 'number' } },
              },
              test: {
                type: 'object',
                additionalProperties: false,
                required: ['by', 'text'],
                properties: {
                  by: { enum: ['agent', 'words'] },
                  agentId: open,
                  text: open,
                  is: { enum: ['has', 'same', 'more', 'less', 'empty'] },
                  value: { type: 'string', maxLength: 1000 },
                },
                if: { properties: { by: { const: 'agent' } } },
                then: { required: ['agentId'] },
                else: { required: ['is', 'value'] },
              },
            },
            oneOf: [
              kind('if', 'test'),
              kind('agent', 'agentId', 'text'),
              kind('tool', 'agentId', 'tool', 'input'),
              kind('approval', 'text'),
            ],
          },
        },
      }),
      async (request) => ({ id: await core().workflows.save(me(), request.body) }),
    );
    routes.post<Params & { Body: { input?: string } }>(
      '/api/workflows/:id/run',
      body([], { input: { type: 'string', maxLength: 100_000 } }),
      async (request) => {
        const { input } = request.body;
        const start = { from: 'person' as const, ...(input && { input }) };
        return { runId: await core().workflows.run(me(), request.params.id, start) };
      },
    );
    routes.post<Params>('/api/workflows/runs/:id/stop', async (request) => {
      await core().workflows.end(me(), request.params.id);
      return {};
    });
    routes.delete<Params>('/api/workflows/:id', async (request) => {
      await core().workflows.delete(me(), request.params.id);
      return {};
    });
    /** The tools a step of a workflow can use, which are those of its agent. */
    routes.get<Params>('/api/agents/:id/tools', async (request) =>
      (await core().workflows.tools(me(), request.params.id)).map(
        ({ name, description, input }) => ({ name, description, input }),
      ),
    );

    routes.get('/api/rules', () => core().rules.list(me()));
    routes.put<{ Body: { id?: string; answer: Permission['answer']; rule: Choice } }>(
      '/api/rules',
      body(['answer', 'rule'], {
        id: text,
        answer: { enum: ['allow', 'ask', 'deny'] },
        rule: choice,
      }),
      async (request) => {
        const { id, answer, rule } = request.body;
        await core().rules.save(me(), { ...rule, ...(id && { id }), answer });
        return {};
      },
    );
    routes.delete<Params>('/api/rules/:id', async (request) => {
      await core().rules.delete(me(), request.params.id);
      return {};
    });

    routes.put<Params & { Body: { tool: string; effect: ToolEffect } }>(
      '/api/servers/:id/effect',
      body(['tool', 'effect'], {
        tool: text,
        effect: { enum: ['read', 'change', 'run', 'erase'] },
      }),
      async (request) => {
        const { tool, effect } = request.body;
        await core().connections.setEffect(me(), request.params.id, tool, effect);
        return {};
      },
    );

    routes.get<{ Querystring: Record<string, string> }>('/api/activity', async (request) => {
      const { agentId, pluginId, result, text: words, since, until, after } = request.query;
      return core().history(me(), {
        ...(agentId && { agentId }),
        ...(pluginId && { pluginId }),
        ...((result === 'done' || result === 'failed' || result === 'refused') && { result }),
        ...(words && { text: words }),
        ...(since && { since }),
        ...(until && { until }),
        ...(after && { after }),
      });
    });

    routes.post<{ Body: { paused: boolean } }>(
      '/api/pause',
      body(['paused'], { paused: { type: 'boolean' } }),
      async (request) => {
        await core().pauseEverything(me(), request.body.paused);
        if (request.body.paused) code.stopWork();
        return {};
      },
    );

    routes.get('/api/plugins', () => core().pluginForms(me()));
    const sharingNow = async (): Promise<Sharing_> => ({
      on: await core().shared(),
      links: sharing()?.links() ?? [],
    });
    routes.get('/api/sharing', () => sharingNow());
    routes.put<{ Body: { on: boolean } }>(
      '/api/sharing',
      body(['on'], { on: { type: 'boolean' } }),
      async (request) => {
        // Only from this computer, so that another device cannot open NetroBot wider.
        if (!isLocal(request)) {
          throw Object.assign(new Error('Change this on the computer that runs NetroBot.'), {
            statusCode: 403,
          });
        }
        await core().setShared(me(), request.body.on);
        await sharing()?.set(request.body.on);
        return sharingNow();
      },
    );
    const onThisComputer = (request: FastifyRequest) => {
      if (!isLocal(request)) {
        throw Object.assign(new Error('Do this on the computer that runs NetroBot.'), {
          statusCode: 403,
        });
      }
    };
    routes.get('/api/backups', () => core().backups.view(me()));
    routes.put<{ Body: BackupSettings }>(
      '/api/backups',
      body(['every', 'to', 'keep'], {
        every: { enum: ['off', 'day', 'week'] },
        to: { type: 'string', maxLength: 500 },
        keep: { type: 'integer', minimum: 1, maximum: 100 },
      }),
      async (request) => {
        onThisComputer(request);
        await core().backups.set(me(), request.body);
        return {};
      },
    );
    routes.post('/api/backups', async () => ({ file: await core().backups.now(me()) }));
    routes.post<{ Body: { file: string } }>(
      '/api/backups/restore',
      body(['file'], { file: { type: 'string', maxLength: 200 } }),
      async (request) => {
        onThisComputer(request);
        const path = await core().backups.path(me(), request.body.file);
        return data!.restore(path);
      },
    );
    routes.get('/api/updates', () => core().updates.state(me()));
    routes.put<{ Body: { check: boolean; channel: 'stable' | 'beta' } }>(
      '/api/updates',
      body(['check', 'channel'], {
        check: { type: 'boolean' },
        channel: { enum: ['stable', 'beta'] },
      }),
      async (request) => {
        await core().updates.set(me(), request.body);
        return {};
      },
    );
    routes.post<{ Body: { version: string; anyway?: boolean } }>(
      '/api/updates/install',
      body(['version'], { version: { type: 'string' }, anyway: { type: 'boolean' } }),
      async (request) => {
        onThisComputer(request);
        await core().updates.install(me(), request.body.version, request.body.anyway);
        return {};
      },
    );
    routes.post('/api/updates/back', async (request) => {
      onThisComputer(request);
      await core().updates.goBack(me());
      // The data now fits the version before, so this one must not go on using it.
      setTimeout(() => process.exit(0), 500);
      return {};
    });
    routes.get('/api/changes', async () => [
      ...(await core().workflows.waiting(me())),
      ...(await core().changes.waiting(me())),
    ]);
    routes.post<Params & { Body: { yes: boolean; shown: string } }>(
      '/api/changes/:id',
      body(['yes', 'shown'], { yes: { type: 'boolean' }, shown: { type: 'string' } }),
      async (request) => {
        const { shown, yes } = request.body;
        const { id } = request.params;
        if (isWorkflowTask(id)) await core().workflows.answer(me(), id, shown, yes);
        else await core().changes.answer(me(), id, shown, yes);
        return {};
      },
    );
    routes.get('/api/senders', () => core().channels.senders(me()));
    type One = { Params: { channel: string; sender: string }; Body: { state?: 'allowed' } };
    routes.put<One>(
      '/api/senders/:channel/:sender',
      body([], { state: { enum: ['allowed', 'blocked', 'owner'] } }),
      async (request) => {
        const { channel, sender } = request.params;
        await core().channels.setSender(me(), channel, sender, request.body.state);
        return {};
      },
    );
    routes.get('/api/places', () => core().channels.places(me()));
    type Shared = {
      Params: { channel: string; place: string };
      Body: { state?: 'allowed' | 'blocked'; agentId?: string };
    };
    routes.put<Shared>(
      '/api/places/:channel/:place',
      body([], { state: { enum: ['allowed', 'blocked'] }, agentId: text }),
      async (request) => {
        const { channel, place } = request.params;
        await core().channels.setPlace(me(), channel, place, request.body);
        return {};
      },
    );
    routes.get('/api/library', () => core().library.shelf(me()));
    routes.post<{ Body: { link?: string; file?: string } }>(
      '/api/library/read',
      {
        bodyLimit: 8 * 1024 * 1024,
        ...body([], { link: { type: 'string', maxLength: 2000 }, file: { type: 'string' } }),
      },
      async (request) => {
        const { link, file = '' } = request.body;
        if (link !== undefined) return core().library.fromLink(me(), link);
        return core().library.fromFile(me(), Buffer.from(file, 'base64'));
      },
    );
    routes.post<{ Body: { token: string; password?: string } }>(
      '/api/library',
      body(['token'], { token: text, password: { type: 'string', maxLength: 200 } }),
      async (request) => {
        await core().library.add(me(), request.body.token, request.body.password);
        return {};
      },
    );
    routes.delete<Params & { Querystring: { data?: string } }>(
      '/api/library/:id',
      async (request) => {
        const data = request.query.data === 'true';
        await core().library.remove(me(), request.params.id, { data });
        return {};
      },
    );
    routes.get<Params>('/api/library/:id/use', (request) =>
      core().library.plan(me(), request.params.id),
    );
    routes.post<Params & { Body: { password?: string; stopJobs?: boolean } }>(
      '/api/library/:id/use',
      body([], {
        password: { type: 'string', maxLength: 200 },
        stopJobs: { type: 'boolean' },
      }),
      async (request) => {
        await core().library.use(me(), request.params.id, request.body);
        return {};
      },
    );
    routes.post<Params>('/api/library/:id/back-again', async (request) => {
      await core().library.bringBack(me(), request.params.id);
      return {};
    });
    routes.post<Params & { Body: { password?: string } }>(
      '/api/library/:id/go-back',
      body([], { password: { type: 'string', maxLength: 200 } }),
      async (request) => {
        await core().library.goBack(me(), request.params.id, request.body.password);
        return {};
      },
    );
    routes.put<Params & { Body: { [name: string]: Json } }>(
      '/api/plugins/:id/settings',
      { schema: { body: { type: 'object' } } },
      async (request) => {
        await core().saveSettings(me(), request.params.id, request.body);
        return {};
      },
    );

    routes.get('/api/costs', () => core().costs.summary(me()));
    routes.put<{ Body: { cap: number | null } }>(
      '/api/costs/cap',
      body(['cap'], { cap: { type: ['number', 'null'], minimum: 0 } }),
      async (request) => {
        await core().costs.setCap(me(), request.body.cap);
        return {};
      },
    );
    routes.put<{ Body: { cap: number | null } }>(
      '/api/costs/job-cap',
      body(['cap'], { cap: { type: ['number', 'null'], minimum: 0 } }),
      async (request) => {
        await core().costs.setJobCap(me(), request.body.cap);
        return {};
      },
    );
    const amount = { type: 'number', minimum: 0 };
    routes.put<{ Body: { pluginId: string; model: string; price: Price | null } }>(
      '/api/costs/price',
      body(['pluginId', 'model', 'price'], {
        pluginId: text,
        model: text,
        price: {
          type: ['object', 'null'],
          required: ['input', 'output'],
          properties: { input: amount, output: amount },
          additionalProperties: false,
        },
      }),
      async (request) => {
        const { pluginId, model, price } = request.body;
        await core().costs.setPrice(me(), pluginId, model, price);
        return {};
      },
    );

    const sentence = { type: 'string', maxLength: 2000 };
    const zone = { type: 'string', minLength: 1, maxLength: 100 };
    routes.get('/api/profile', async (): Promise<Profile> => ({
      ...(await core().profile.get(me())),
      tips: await core().tips.on(me()),
    }));
    routes.put<{ Body: Partial<Profile> & { timeZone: string } }>(
      '/api/profile',
      body(['timeZone'], {
        timeZone: zone,
        about: sentence,
        personality: sentence,
        rules: sentence,
        checkIn: { type: ['string', 'null'], maxLength: 5 },
        tips: { type: 'boolean' },
      }),
      async (request) => {
        const { timeZone, tips, ...change } = request.body;
        await core().profile.save(me(), change, timeZone);
        if (tips !== undefined) await core().tips.set(me(), tips);
        return {};
      },
    );
    routes.post('/api/intro', () => core().intro.start(me()));
    routes.delete('/api/intro', async () => {
      await core().intro.skip(me());
      return {};
    });
    routes.post<{ Body: { step: number; answer: string | null; timeZone: string } }>(
      '/api/intro/answer',
      body(['step', 'answer', 'timeZone'], {
        step: { type: 'integer', minimum: 0 },
        answer: { type: ['string', 'null'], maxLength: 2000 },
        timeZone: zone,
      }),
      async (request) => {
        const { step, answer, timeZone } = request.body;
        await core().intro.answer(me(), step, answer, timeZone);
        return {};
      },
    );
    routes.get('/api/tip', async () => ({ tip: (await core().tips.get(me())) ?? null }));
    routes.delete<Params>('/api/tip/:id', async (request) => {
      await core().tips.close(me(), request.params.id);
      return {};
    });

    const days = { type: ['integer', 'null'], minimum: 1 };
    routes.get('/api/settings', async () => ({
      clearChatsAfterDays: await core().chats.clearAfter(me()),
      clearActivityAfterDays: await core().activity.clearAfter(me()),
    }));
    routes.put<{
      Body: { clearChatsAfterDays: number | null; clearActivityAfterDays: number | null };
    }>(
      '/api/settings',
      body(['clearChatsAfterDays', 'clearActivityAfterDays'], {
        clearChatsAfterDays: days,
        clearActivityAfterDays: days,
      }),
      async (request) => {
        await core().chats.setClearAfter(me(), request.body.clearChatsAfterDays);
        await core().activity.setClearAfter(me(), request.body.clearActivityAfterDays);
        return {};
      },
    );

    routes.post<{ Querystring: { name?: string; type?: string } }>(
      '/api/files',
      { bodyLimit: largestFile },
      async (request) => {
        const { name = 'file', type = 'application/octet-stream' } = request.query;
        let size = 0;
        async function* limited() {
          for await (const part of request.body as AsyncIterable<Uint8Array>) {
            size += part.length;
            if (size > largestFile) {
              throw Object.assign(new Error('That file is too large. The most is 20 MB.'), {
                statusCode: 413,
              });
            }
            yield part;
          }
        }
        return core().files.save(me(), { name: name.slice(0, 200), type }, limited());
      },
    );
    routes.get<Params>('/api/files/:id', async (request, reply) => {
      const info = await core().files.info(me(), request.params.id);
      if (!info) return reply.code(404).send({ message: 'That file does not exist.' });
      const show = pictures.test(info.type);
      return reply
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-disposition',
          `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(info.name)}`,
        )
        .type(show ? info.type : 'application/octet-stream')
        .send(Readable.from(core().files.read(me(), info.id)));
    });
  });
}
