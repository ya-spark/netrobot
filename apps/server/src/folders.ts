import { type AgentFolder, PluginFailure, type Scope } from '@netro-runtime/contracts';
import type { NetroBot } from '@netrobot/core';
import type { FastifyInstance } from 'fastify';

type Agent = { Params: { id: string } };
type Folder = { Params: { id: string; folderId: string } };
type Choice = Pick<AgentFolder, 'path' | 'access' | 'commands' | 'trusted'>;

const choice = {
  schema: {
    body: {
      type: 'object',
      required: ['path', 'access', 'commands', 'trusted'],
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4000 },
        access: { enum: ['read', 'ask', 'change'] },
        commands: { type: 'boolean' },
        trusted: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
};

/** The folders an agent may work in. The routes it joins let only the signed-in owner in. */
export function folderRoutes(routes: FastifyInstance, core: () => NetroBot, me: () => Scope) {
  routes.get<Agent>('/api/agents/:id/folders', (request) =>
    core().folders.list(me(), request.params.id),
  );
  /** Adds a folder, or changes what the agent may do in one it has. */
  routes.put<Agent & { Body: Choice }>('/api/agents/:id/folders', choice, async (request) => {
    const agentId = request.params.id;
    const agents = await core().plugins.use('agents');
    if (!(await agents.get(me(), agentId))) {
      throw new PluginFailure('not_found', 'That agent does not exist.');
    }
    return core().folders.save(me(), { agentId, ...request.body });
  });
  routes.delete<Folder>('/api/agents/:id/folders/:folderId', async (request) => {
    const { id, folderId } = request.params;
    const own = await core().folders.list(me(), id);
    if (!own.some((folder) => folder.id === folderId)) {
      throw new PluginFailure('not_found', 'The agent does not have that folder.');
    }
    await core().folders.delete(me(), folderId);
    return {};
  });
}
