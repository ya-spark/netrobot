import type { Scope } from '@netro-runtime/contracts';
import {
  addressesIn,
  type FileOptions,
  largestDocument,
  type NetroBot,
  type NewComment,
  type Wanted,
} from '@netrobot/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { commentPlace } from './users.js';

const name = { type: 'string', minLength: 1, maxLength: 400 };
const folder = { type: 'string', maxLength: 200 };
const id = { type: 'string', maxLength: 100 };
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
/** Null comes first, as it would else be taken for an empty text. */
const nullable = (schema: object) => ({ anyOf: [{ type: 'null' }, schema] });
const large = { bodyLimit: 8 * 1024 * 1024 };

type One = { Params: { id: string } };
type Version = { Params: { id: string; version: number } };
const version = {
  schema: {
    params: { type: 'object', properties: { id, version: { type: 'integer', minimum: 1 } } },
  },
};

async function received(content: unknown): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of content as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > largestDocument) {
      throw Object.assign(new Error('That file is too large. The most is 25 MB.'), {
        statusCode: 413,
      });
    }
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const download = (reply: FastifyReply, file: { name: string; bytes: Uint8Array }) =>
  reply
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", '%27')}`,
    )
    .type('application/octet-stream')
    .send(Buffer.from(file.bytes));

/** The Artefacts screen. The routes it joins let only the signed-in owner in. */
export function artefactRoutes(routes: FastifyInstance, core: () => NetroBot, me: () => Scope) {
  const artefacts = () => core().artefacts;

  routes.get('/api/artefacts', () => artefacts().list(me()));
  routes.get('/api/artefacts/templates', () => artefacts().templates(me()));
  routes.post<{ Body: Wanted & { name?: string; folder?: string } }>(
    '/api/artefacts',
    body(
      {},
      {
        ...{ kind: { enum: ['document', 'slides', 'sheet'] }, name, folder, template: id },
        brandId: nullable(id),
        fill: {
          type: 'object',
          maxProperties: 100,
          additionalProperties: { type: 'string', maxLength: 500 },
        },
      },
    ),
    async (request) => ({ id: await artefacts().create(me(), request.body) }),
  );
  /** Reads a Word or PowerPoint file into a new one. */
  routes.post<{ Querystring: { name?: string; folder?: string; template?: string } }>(
    '/api/artefacts/import',
    { bodyLimit: largestDocument },
    async (request) => {
      const { name = '', folder, template } = request.query;
      const { id, leftOut } = await artefacts().import(me(), name, await received(request.body), {
        ...(folder !== undefined && { folder }),
        isTemplate: template === 'true',
      });
      return { id, leftOut };
    },
  );
  routes.get('/api/artefacts/access', () => artefacts().access(me()));
  routes.put<One & { Body: { access: 'none' | 'read' | 'write' } }>(
    '/api/agents/:id/artefacts',
    body({ access: { enum: ['none', 'read', 'write'] } }),
    async (request) => {
      await artefacts().giveAgent(me(), request.params.id, request.body.access);
      return {};
    },
  );

  routes.get<One>('/api/artefacts/:id', (request) => artefacts().get(me(), request.params.id));
  /** Asked often by an open editor, to see if others changed it. */
  routes.get<One>('/api/artefacts/:id/revision', async (request) => ({
    revision: await artefacts().revision(me(), request.params.id),
  }));
  routes.put<One & { Body: { revision: number; content?: object; name?: string } }>(
    '/api/artefacts/:id',
    { ...large, ...body({ revision: { type: 'integer' } }, { content: { type: 'object' }, name }) },
    (request) => artefacts().save(me(), request.params.id, request.body),
  );
  routes.delete<One>('/api/artefacts/:id', async (request) => {
    await artefacts().delete(me(), request.params.id);
    return {};
  });
  routes.put<One & { Body: { folder: string } }>(
    '/api/artefacts/:id/folder',
    body({ folder }),
    async (request) => {
      await artefacts().sort(me(), request.params.id, request.body.folder);
      return {};
    },
  );
  routes.post<One>('/api/artefacts/:id/copy', async (request) => ({
    id: await artefacts().copy(me(), request.params.id),
  }));
  routes.post<One>('/api/artefacts/:id/template', async (request) => ({
    id: await artefacts().toTemplate(me(), request.params.id),
  }));
  routes.put<One & { Body: { brandId: string | null } }>(
    '/api/artefacts/:id/brand',
    body({ brandId: nullable(id) }),
    async (request) => {
      await artefacts().setBrand(me(), request.params.id, request.body.brandId);
      return {};
    },
  );

  routes.get<One>('/api/artefacts/:id/versions', (request) =>
    artefacts().versions(me(), request.params.id),
  );
  routes.get<Version>('/api/artefacts/:id/versions/:version', version, (request) =>
    artefacts().version(me(), request.params.id, request.params.version),
  );
  routes.post<Version>('/api/artefacts/:id/versions/:version/restore', version, async (request) => {
    await artefacts().restore(me(), request.params.id, request.params.version);
    return {};
  });

  type Asked = {
    text: string;
    selection?: string;
    before?: { from: 'person' | 'agent'; text: string }[];
  };
  routes.post<One & { Body: Asked }>(
    '/api/artefacts/:id/ask',
    body(
      { text: { type: 'string', minLength: 1, maxLength: 8000 } },
      {
        selection: { type: 'string', maxLength: 50_000 },
        before: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            required: ['from', 'text'],
            additionalProperties: false,
            properties: {
              from: { enum: ['person', 'agent'] },
              text: { type: 'string', maxLength: 8000 },
            },
          },
        },
      },
    ),
    (request) => artefacts().ask(me(), request.params.id, request.body),
  );

  routes.post<One & { Querystring: { name?: string } }>(
    '/api/artefacts/:id/pictures',
    { bodyLimit: largestDocument },
    async (request) => ({
      id: await artefacts().addPicture(
        me(),
        request.params.id,
        request.query.name ?? '',
        await received(request.body),
      ),
    }),
  );
  routes.get<{ Params: { id: string; pictureId: string } }>(
    '/api/artefacts/:id/pictures/:pictureId',
    async (request, reply) => {
      const { id, pictureId } = request.params;
      const { type, bytes } = await artefacts().file(me(), id, pictureId);
      if (!type.startsWith('image/')) return reply.code(404).send({ message: 'Not a picture.' });
      return reply
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'private, max-age=31536000, immutable')
        .type(type)
        .send(Buffer.from(bytes));
    },
  );
  routes.get<One>('/api/artefacts/:id/original', async (request, reply) =>
    download(reply, await artefacts().file(me(), request.params.id)),
  );
  const wanted = {
    as: { enum: ['own', 'pdf', 'png', 'csv'] },
    paper: { enum: ['a4', 'letter'] },
    notes: { type: 'boolean' },
  };
  routes.get<One & { Querystring: FileOptions }>(
    '/api/artefacts/:id/file',
    { schema: { querystring: { type: 'object', properties: wanted } } },
    async (request, reply) =>
      download(reply, await artefacts().export(me(), request.params.id, request.query)),
  );
  /** From the owner's own mailbox, once they have read it and pressed Send. */
  routes.post<One & { Body: FileOptions & { to: string; subject: string; text: string } }>(
    '/api/artefacts/:id/send',
    body(
      {
        to: { type: 'string', minLength: 1, maxLength: 10_000 },
        subject: { type: 'string', minLength: 1, maxLength: 400 },
        text: { type: 'string', minLength: 1, maxLength: 20_000 },
      },
      wanted,
    ),
    async (request) => {
      const { to, ...letter } = request.body;
      await artefacts().send(me(), request.params.id, { ...letter, to: addressesIn(to) });
      return {};
    },
  );

  const brands = () => core().brands;
  const colour = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
  const font = { type: 'string', maxLength: 60 };
  const brand = body(
    { name, accent: colour, text: colour, back: colour, headings: font, font },
    { second: colour, footer: { type: 'string', maxLength: 200 } },
  );
  routes.get('/api/brands', () => brands().list(me()));
  routes.post<{ Body: { name: string } }>('/api/brands', brand, async (request) => ({
    id: await brands().save(me(), undefined, request.body),
  }));
  routes.put<One & { Body: { name: string } }>('/api/brands/:id', brand, async (request) => ({
    id: await brands().save(me(), request.params.id, request.body),
  }));
  routes.delete<One>('/api/brands/:id', async (request) => {
    await brands().delete(me(), request.params.id);
    return {};
  });
  /** The one that new artefacts get. */
  routes.put<{ Body: { brandId: string | null } }>(
    '/api/brands/usual',
    body({ brandId: nullable(id) }),
    async (request) => {
      await brands().setUsual(me(), request.body.brandId);
      return {};
    },
  );
  routes.post<One>('/api/brands/:id/restyle', async (request) => ({
    changed: await artefacts().restyle(me(), request.params.id),
  }));
  routes.post<One>('/api/brands/:id/logo', { bodyLimit: largestDocument }, async (request) => {
    await brands().setLogo(me(), request.params.id, await received(request.body));
    return {};
  });
  routes.delete<One>('/api/brands/:id/logo', async (request) => {
    await brands().setLogo(me(), request.params.id, undefined);
    return {};
  });
  routes.get<One>('/api/brands/:id/logo', async (request, reply) => {
    const { type, bytes } = await brands().logo(me(), request.params.id);
    return (
      reply
        .header('x-content-type-options', 'nosniff')
        // Its address is another one each time it changes.
        .header('cache-control', 'private, max-age=31536000, immutable')
        .type(type)
        .send(Buffer.from(bytes))
    );
  });

  const comments = () => core().comments;
  type Thread = { Params: { id: string; threadId: string } };
  const text = { type: 'string', minLength: 1, maxLength: 8000 };
  const ids = { type: 'array', minItems: 1, maxItems: 500, items: id };

  routes.get<One>('/api/artefacts/:id/comments', (request) =>
    comments().list(me(), request.params.id),
  );
  routes.post<One & { Body: NewComment }>(
    '/api/artefacts/:id/comments',
    body(
      { text },
      {
        threadId: id,
        place: commentPlace,
        onlyMe: { type: 'boolean' },
      },
    ),
    (request) => comments().add(me(), request.params.id, request.body),
  );
  routes.patch<Thread & { Body: { resolved: boolean } }>(
    '/api/artefacts/:id/comments/:threadId',
    body({ resolved: { type: 'boolean' } }),
    async (request) => {
      const { id, threadId } = request.params;
      await comments().resolve(me(), id, threadId, request.body.resolved);
      return {};
    },
  );
  /** Who sees one comment: everyone who can open the artefact, or only the owner. */
  routes.put<Thread & { Body: { onlyMe: boolean } }>(
    '/api/artefacts/:id/comments/:threadId/seen',
    body({ onlyMe: { type: 'boolean' } }),
    async (request) => {
      const { id, threadId: commentId } = request.params;
      await comments().show(me(), id, commentId, request.body.onlyMe);
      return {};
    },
  );
  routes.delete<Thread>('/api/artefacts/:id/comments/:threadId', async (request) => {
    await comments().delete(me(), request.params.id, request.params.threadId);
    return {};
  });
  /** An agent goes through them. What it says comes with the list of comments. */
  routes.post<One & { Body: { threadIds: string[]; agentId: string; note?: string } }>(
    '/api/artefacts/:id/comments/send',
    body({ threadIds: ids, agentId: id }, { note: { type: 'string', maxLength: 8000 } }),
    async (request) => {
      await comments().send(me(), request.params.id, request.body);
      return {};
    },
  );
  routes.post<One & { Body: { commentIds: string[]; accept: boolean } }>(
    '/api/artefacts/:id/comments/decide',
    body({ commentIds: ids, accept: { type: 'boolean' } }),
    (request) => comments().decide(me(), request.params.id, request.body),
  );
}
