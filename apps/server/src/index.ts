import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { ServerStatus } from '@netrobot/contracts';
import { dataFolder, NetroBot, type PluginPackage, readPackages } from '@netrobot/core';
import Fastify, { type FastifyInstance } from 'fastify';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

export interface ServerOptions {
  /** Folder holding the built web app. */
  webRoot?: string;
}

export function createServer({
  webRoot = fileURLToPath(new URL('../../web/dist', import.meta.url)),
}: ServerOptions = {}): FastifyInstance {
  const server = Fastify();
  server.get('/api/status', (): ServerStatus => ({ name: 'NetroBot', version }));
  server.register(fastifyStatic, { root: webRoot });
  return server;
}

export interface StartOptions extends ServerOptions {
  port?: number;
  /** Where everything that belongs to the user is kept. */
  data?: string;
}

async function startCore(data?: string): Promise<NetroBot> {
  const folder = dataFolder(data);
  const found = [
    ...(await readPackages(fileURLToPath(new URL('../../../plugins', import.meta.url)), {
      bundled: true,
      version,
    })),
    ...(await readPackages(folder.plugins, { bundled: false, version })),
  ];
  const packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  const core = await NetroBot.start({ folder, packages });
  for (const item of found) {
    if ('problems' in item) {
      core.log('error', 'core', `The plugin in ${item.folder} cannot be used`, item.problems);
    }
  }
  return core;
}

/** Listens only on this computer, so nothing else on the network can reach it. */
export async function startServer({ port = 4310, data, ...options }: StartOptions = {}): Promise<{
  url: string;
  stop: () => Promise<void>;
}> {
  const core = await startCore(data);
  const server = createServer(options);
  server.addHook('onClose', () => core.stop());
  try {
    const url = await server.listen({ host: '127.0.0.1', port });
    return { url, stop: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}
