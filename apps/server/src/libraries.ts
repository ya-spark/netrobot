import type { Scope } from '@netro-runtime/contracts';
import type { NetroBot } from '@netrobot/core';
import type { FastifyInstance } from 'fastify';
import { largestDocument } from '@netrobot/core';

const text = { type: 'string', minLength: 1, maxLength: 4000 };
const ids = { type: 'array', maxItems: 200, items: text };
/** The folder an agent may use in a library, by the id of the library. */
export const libraryFolders = {
  type: 'object',
  maxProperties: 200,
  additionalProperties: { type: 'string', maxLength: 4000 },
};
const body = (properties: Record<string, object>, optional: Record<string, object> = {}) => ({
  schema: {
    body: {
      type: 'object',
      required: Object.keys(properties),
      properties: { ...properties, ...optional },
      additionalProperties: false,
    },
  },
});

type Library = { Params: { id: string } };
type At = { Params: { id: string }; Querystring: { path?: string } };

/** The Libraries screen. The routes it joins let only the signed-in owner in. */
export function libraryRoutes(routes: FastifyInstance, core: () => NetroBot, me: () => Scope) {
  const documents = () => core().documents;

  routes.get('/api/libraries', () => documents().list(me()));
  routes.post<{ Body: { name: string } }>(
    '/api/libraries',
    body({ name: text }),
    async (request) => ({ id: await documents().create(me(), request.body.name) }),
  );
  routes.put<Library & { Body: { name: string } }>(
    '/api/libraries/:id/name',
    body({ name: text }),
    async (request) => {
      await documents().rename(me(), request.params.id, request.body.name);
      return {};
    },
  );
  routes.put<Library & { Body: { agentIds: string[] } }>(
    '/api/libraries/:id/agents',
    body({ agentIds: ids }),
    async (request) => {
      await documents().give(me(), request.params.id, request.body.agentIds);
      return {};
    },
  );
  routes.delete<Library>('/api/libraries/:id', async (request) => {
    await documents().delete(me(), request.params.id);
    return {};
  });
  type Given = { libraryIds: string[]; folders?: { [id: string]: string } };
  routes.put<Library & { Body: Given }>(
    '/api/agents/:id/libraries',
    body({ libraryIds: ids }, { folders: libraryFolders }),
    async (request) => {
      const { libraryIds, folders } = request.body;
      await documents().giveAgent(me(), request.params.id, libraryIds, folders);
      return {};
    },
  );

  routes.post<Library & { Querystring: { name?: string; folder?: string } }>(
    '/api/libraries/:id/files',
    { bodyLimit: largestDocument },
    async (request) => {
      let size = 0;
      async function* limited() {
        for await (const part of request.body as AsyncIterable<Uint8Array>) {
          size += part.length;
          if (size > largestDocument) {
            throw Object.assign(new Error('That file is too large. The most is 25 MB.'), {
              statusCode: 413,
            });
          }
          yield part;
        }
      }
      const { name = '', folder } = request.query;
      const { id } = request.params;
      return { name: await documents().add(me(), id, name, limited(), folder) };
    },
  );
  /** What is in one folder. */
  routes.get<At>('/api/libraries/:id/contents', (request) =>
    documents().look(me(), request.params.id, request.query.path ?? ''),
  );
  routes.get<At>('/api/libraries/:id/text', (request) =>
    documents().preview(me(), request.params.id, request.query.path ?? ''),
  );
  routes.get<Library & { Querystring: { words?: string } }>(
    '/api/libraries/:id/search',
    (request) =>
      documents().try(me(), request.params.id, (request.query.words ?? '').slice(0, 500)),
  );
  routes.get<At>('/api/libraries/:id/file', async (request, reply) => {
    const { path = '' } = request.query;
    const bytes = await documents().download(me(), request.params.id, path);
    const name = encodeURIComponent(path.split('/').at(-1)!);
    return reply
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename*=UTF-8''${name}`)
      .type('application/octet-stream')
      .send(Buffer.from(bytes));
  });
  routes.delete<At>('/api/libraries/:id/file', async (request) => {
    await documents().remove(me(), request.params.id, request.query.path ?? '');
    return {};
  });
  routes.post<Library & { Body: { path: string } }>(
    '/api/libraries/:id/own-folders',
    body({ path: text }),
    async (request) => {
      await documents().addFolder(me(), request.params.id, request.body.path);
      return {};
    },
  );
  routes.delete<At>('/api/libraries/:id/own-folders', async (request) => {
    await documents().removeFolder(me(), request.params.id, request.query.path ?? '');
    return {};
  });

  routes.post<Library & { Body: { path: string } }>(
    '/api/libraries/:id/folders',
    body({ path: text }),
    async (request) => {
      await documents().link(me(), request.params.id, request.body.path);
      return {};
    },
  );
  routes.delete<{ Params: { id: string; folderId: string } }>(
    '/api/libraries/:id/folders/:folderId',
    async (request) => {
      await documents().unlink(me(), request.params.id, request.params.folderId);
      return {};
    },
  );
  routes.get<{ Querystring: { path?: string } }>('/api/folders', (request) =>
    documents().browse(me(), request.query.path || undefined),
  );
}
