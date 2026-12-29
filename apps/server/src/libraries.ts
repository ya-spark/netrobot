import type { Scope } from '@netro-runtime/contracts';
import type { NetroBot } from '@netrobot/core';
import type { FastifyInstance } from 'fastify';
import { largestDocument } from '@netrobot/core';

const text = { type: 'string', minLength: 1, maxLength: 4000 };
const ids = { type: 'array', maxItems: 200, items: text };
const body = (properties: Record<string, object>) => ({
  schema: {
    body: {
      type: 'object',
      required: Object.keys(properties),
      properties,
      additionalProperties: false,
    },
  },
});

type Library = { Params: { id: string } };
type File = { Params: { id: string; name: string } };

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
  routes.put<Library & { Body: { libraryIds: string[] } }>(
    '/api/agents/:id/libraries',
    body({ libraryIds: ids }),
    async (request) => {
      await documents().giveAgent(me(), request.params.id, request.body.libraryIds);
      return {};
    },
  );

  routes.post<Library & { Querystring: { name?: string } }>(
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
      const { name = '' } = request.query;
      return { name: await documents().add(me(), request.params.id, name, limited()) };
    },
  );
  routes.get<File>('/api/libraries/:id/files/:name', async (request, reply) => {
    const { id, name } = request.params;
    const bytes = await documents().download(me(), id, name);
    return reply
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
      .type('application/octet-stream')
      .send(Buffer.from(bytes));
  });
  routes.delete<File>('/api/libraries/:id/files/:name', async (request) => {
    await documents().remove(me(), request.params.id, request.params.name);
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
