import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  findPython,
  GatewayFailure,
  type PythonTool,
  pythonServer,
  PythonTools,
  website,
} from '@netro-gateway/core';
import {
  type Effect,
  type Json,
  PluginFailure,
  type Scope,
  type ToolEffect,
  type ToolServer,
} from '@netro-runtime/contracts';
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
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const { href } = pathToFileURL(pythonServer);
  await writeFile(launcherIn(pluginData), `import ${JSON.stringify(href)};\n`);
}

/** The words that the owner can also say, for every effect that there is. */
const shown: Record<Effect, ToolEffect> = {
  read: 'read',
  draft: 'change',
  change: 'change',
  delete: 'change',
  send: 'run',
  post: 'run',
  run: 'run',
  spend: 'erase',
  erase: 'erase',
};

/**
 * Tools the owner writes in Python on the Gateways page. The gateway package keeps and runs them.
 * To agents each is one more MCP server that the owner added, so permissions work as for any.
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

  /** Which tool a server has. It is empty for one from an older version, which has them all. */
  const nameIn = ({ added, description }: ToolServer): string | undefined => {
    const start = `node ${launcher()} ${folder()}`;
    return added && description.startsWith(start)
      ? description.slice(start.length).trim()
      : undefined;
  };
  const serverOf = async (name: string) =>
    (await core().connections.list(me())).find((server) => nameIn(server) === name);

  /** Makes the server for one tool, before anyone can call it. */
  const add = async (name: string, effect: ToolEffect): Promise<string> => {
    const args = [launcher(), folder(), name];
    const id = await core().connections.add(me(), { name, command: 'node', args });
    await core().connections.setEffect(me(), id, name, effect);
    return id;
  };

  /** Older versions had one server with every tool. Its gateways get each of those tools instead. */
  const split = async () => {
    const old = await serverOf('');
    if (!old) return;
    const ids: string[] = [];
    for (const { name, live } of await plainly(tools().list())) {
      if (live)
        ids.push((await serverOf(name))?.id ?? (await add(name, live.effect as ToolEffect)));
    }
    const gateways = await core().plugins.use('gateways');
    for (const { isDefault: _, ...gateway } of await core().gateways.list(me())) {
      if (!gateway.tools.some(({ pluginId }) => pluginId === old.id)) continue;
      const missing = ids.filter((id) => !gateway.tools.some(({ pluginId }) => pluginId === id));
      const next = gateway.tools.flatMap((tool) =>
        tool.pluginId === old.id ? missing.map((pluginId) => ({ pluginId })) : [tool],
      );
      await gateways.save(me(), { ...gateway, tools: next });
    }
    // Last, so that it is all done again if this did not get to the end.
    await core().gateways.removeServer(me(), old.id);
  };
  /** Puts the tool that is there from the start into the default gateway, once there is one. */
  const addFirst = async (): Promise<boolean> => {
    const usual = (await core().gateways.list(me())).find(({ isDefault }) => isDefault);
    if (!usual) return false;
    const name = await plainly(tools().addFirst());
    if (name === undefined) return true;
    const { isDefault: _, ...gateway } = usual;
    const pluginId = (await serverOf(name))?.id ?? (await add(name, website.effect));
    const gateways = await core().plugins.use('gateways');
    await gateways.save(me(), { ...gateway, tools: [...gateway.tools, { pluginId }] });
    return true;
  };
  const done = new WeakMap<NetroBot, Promise<void>>();
  const ready = () => {
    const now = core();
    const known = done.get(now);
    if (known) return known;
    const work = split().then(async () => {
      if (!(await addFirst())) done.delete(now);
    });
    done.set(now, work);
    work.catch(() => done.delete(now));
    return work;
  };

  routes.get('/api/servers', async () => {
    await ready();
    const { connections } = core();
    return Promise.all(
      (await connections.list(me())).map(async (server) => {
        const customTool = nameIn(server);
        const said = server.added
          ? server.tools
          : await Promise.all(
              server.tools.map(async (tool) => ({
                ...tool,
                effect: shown[await connections.effect(server.id, tool.name)],
              })),
            );
        return { ...server, tools: said, ...(customTool && { customTool }) };
      }),
    );
  });
  routes.get('/api/gateways', async () => {
    await ready();
    return core().gateways.list(me());
  });
  /** Connects to a server with the account of one gateway, and counts what it offers. */
  routes.post<One & { Querystring: { gatewayId?: string } }>(
    '/api/servers/:id/check',
    async (request) => {
      const { id } = request.params;
      const gateway = (await core().gateways.list(me())).find(
        (one) => one.id === request.query.gatewayId,
      );
      const link = gateway?.tools.find(({ pluginId }) => pluginId === id);
      if (!link) throw new PluginFailure('invalid', 'Switch it on in the gateway first.');
      const connected = await core().plugins.use('tools', id, link.signInId);
      return { tools: (await connected.list()).length };
    },
  );

  routes.get('/api/python-tools', async () => {
    await ready();
    const servers = await core().connections.list(me());
    return {
      hasPython: (await findPython()) !== undefined,
      tools: (await plainly(tools().list())).map((tool) => {
        const serverId = servers.find((server) => nameIn(server) === tool.name)?.id;
        return { ...view(tool), ...(serverId !== undefined && { serverId }) };
      }),
    };
  });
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
  routes.post<One & { Querystring: { gatewayId?: string } }>(
    '/api/python-tools/:id/deploy',
    async (request) => {
      const { id } = request.params;
      const { gatewayId } = request.query;
      await ready();
      const tool = await plainly(tools().get(id));
      if (!tool) throw new PluginFailure('not_found', `There is no tool called "${id}".`);
      const gateway = (await core().gateways.list(me())).find((one) =>
        gatewayId === undefined ? one.isDefault : one.id === gatewayId,
      );
      if (!gateway) throw new PluginFailure('not_found', 'That gateway is no longer there.');
      const effect = tool.effect as ToolEffect;
      const before = await serverOf(id);
      // What is said about it counts before anyone can call it.
      if (before) await core().connections.setEffect(me(), before.id, id, effect);
      await plainly(tools().deploy(id));
      if (tool.live) return {};
      const serverId = before?.id ?? (await add(id, effect));
      // From then on, the owner switches it on and off themselves.
      if (gateway.tools.some(({ pluginId }) => pluginId === serverId)) return {};
      const { isDefault: _, ...rest } = gateway;
      const gateways = await core().plugins.use('gateways');
      await gateways.save(me(), { ...rest, tools: [...rest.tools, { pluginId: serverId }] });
      return {};
    },
  );
  routes.post<One>('/api/python-tools/:id/withdraw', async (request) => {
    await plainly(tools().withdraw(request.params.id));
    return {};
  });
  routes.delete<One>('/api/python-tools/:id', async (request) => {
    const { id } = request.params;
    const server = await serverOf(id);
    if (server) await core().gateways.removeServer(me(), server.id);
    await plainly(tools().delete(id));
    return {};
  });
  return ready;
}
