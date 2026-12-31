import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findPython, GatewayFailure, type PythonTool, PythonTools } from '@netro-gateway/core';
import { type Json, PluginFailure, type Scope, type ToolEffect } from '@netro-runtime/contracts';
import type { NetroBot } from '@netrobot/core';
import type { FastifyInstance } from 'fastify';

type One = { Params: { id: string } };
const code = { type: 'string', maxLength: 200_000 };

/** In the words of the runtime, so that the person reads the reason. */
async function plainly<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof GatewayFailure) throw new PluginFailure(error.code, error.message);
    throw error;
  }
}

const view = ({ name, code, effect, live }: PythonTool) => ({
  name,
  code,
  effect,
  isLive: live !== undefined,
  isChanged: live !== undefined && (live.code !== code || live.effect !== effect),
});

const folderIn = (pluginData: string) => join(pluginData, 'python-tools');
const launcherIn = (pluginData: string) => join(folderIn(pluginData), 'server.mjs');

/**
 * Writes the file that starts the tools. Its place never changes, while that of the package can,
 * with an update of NetroBot. So this has to be done before the plugins start.
 */
export async function preparePython(pluginData: string): Promise<void> {
  const folder = folderIn(pluginData);
  const { server } = await new PythonTools(folder).service();
  if (!('command' in server)) throw new Error('The tools have no command.');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const { href } = pathToFileURL(server.args![0]!);
  await writeFile(launcherIn(pluginData), `import ${JSON.stringify(href)};\n`);
}

/**
 * Tools the owner writes in Python on the Gateways page. The gateway package keeps and runs them.
 * To agents they are one more MCP server that the owner added, so permissions work as for any.
 */
export function pythonRoutes(
  routes: FastifyInstance,
  core: () => NetroBot,
  me: () => Scope,
  data: () => string,
) {
  const folder = () => folderIn(data());
  const tools = () => new PythonTools(folder());
  const launcher = () => launcherIn(data());

  /** The server with these tools. It is made with the first one that is deployed. */
  const serverId = async (): Promise<string> => {
    const all = await core().connections.list(me());
    const found = all.find(({ added, description }) => added && description.includes(launcher()));
    if (found) return found.id;
    const args = [launcher(), folder()];
    const id = await core().connections.add(me(), { name: 'My tools', command: 'node', args });
    const own = (await core().gateways.list(me())).find(({ isDefault }) => isDefault);
    if (own) {
      const { isDefault: _, ...gateway } = own;
      const gateways = await core().plugins.use('gateways');
      await gateways.save(me(), { ...gateway, tools: [...gateway.tools, { pluginId: id }] });
    }
    return id;
  };

  routes.get('/api/python-tools', async () => ({
    hasPython: (await findPython()) !== undefined,
    tools: (await plainly(tools().list())).map(view),
  }));
  routes.put<One & { Body: { code: string; effect: ToolEffect; isNew?: boolean } }>(
    '/api/python-tools/:id',
    {
      schema: {
        body: {
          type: 'object',
          required: ['code', 'effect'],
          additionalProperties: false,
          properties: {
            code,
            effect: { enum: ['read', 'change', 'run', 'erase'] },
            isNew: { type: 'boolean' },
          },
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { code, effect, isNew = false } = request.body;
      if (isNew && (await plainly(tools().get(id)))) {
        throw new PluginFailure('invalid', `There is already a tool called "${id}".`);
      }
      await plainly(tools().save(id, code, effect));
      return {};
    },
  );
  routes.post<One & { Body: { code: string; input: Json } }>(
    '/api/python-tools/:id/test',
    {
      schema: {
        body: {
          type: 'object',
          required: ['code', 'input'],
          additionalProperties: false,
          properties: { code, input: { type: 'object' } },
        },
      },
    },
    (request) => plainly(tools().test(request.params.id, request.body.code, request.body.input)),
  );
  routes.post<One>('/api/python-tools/:id/deploy', async (request) => {
    const { id } = request.params;
    // What is said about it counts before anyone can call it.
    const tool = await plainly(tools().get(id));
    if (!tool) throw new PluginFailure('not_found', `There is no tool called "${id}".`);
    await core().connections.setEffect(me(), await serverId(), id, tool.effect as ToolEffect);
    await plainly(tools().deploy(id));
    return {};
  });
  routes.post<One>('/api/python-tools/:id/withdraw', async (request) => {
    await plainly(tools().withdraw(request.params.id));
    return {};
  });
  routes.delete<One>('/api/python-tools/:id', async (request) => {
    await plainly(tools().delete(request.params.id));
    return {};
  });
}
