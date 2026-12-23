import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { ServerStatus } from '@netrobot/contracts';
import {
  type BadPackage,
  dataFolder,
  NetroBot,
  type PluginPackage,
  readPackages,
  withRecovery,
} from '@netrobot/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { recoveryPage } from './recovery.js';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const originals = fileURLToPath(new URL('../../../plugins', import.meta.url));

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
  /** The folder with the plugins that come with NetroBot. */
  bundled?: string;
}

/** Every plugin that can be used, and what is wrong with the others. */
async function findPlugins({ data, bundled = originals }: Pick<StartOptions, 'data' | 'bundled'>) {
  const folder = dataFolder(data);
  const found = [
    ...(await readPackages(bundled, { bundled: true, version })),
    ...(await readPackages(folder.plugins, { bundled: false, version })),
  ];
  const packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  const bad = found.filter((item): item is BadPackage => 'problems' in item);
  return { folder, packages, bad };
}

async function startCore(options: StartOptions): Promise<NetroBot> {
  const { folder, packages, bad } = await findPlugins(options);
  const core = await NetroBot.start({ folder, packages });
  for (const item of bad) {
    core.log('error', 'core', `The plugin in ${item.folder} cannot be used`, item.problems);
  }
  return core;
}

/** Makes a new recovery code. The one before stops working. */
export async function newRecoveryCode(options: Pick<StartOptions, 'data' | 'bundled'> = {}) {
  const { folder, packages } = await findPlugins(options);
  return withRecovery(folder, packages, (recovery) => recovery.newCode());
}

/** From the next start, only the plugins that came with NetroBot run. */
export async function restoreOriginals(options: Pick<StartOptions, 'data' | 'bundled'> = {}) {
  const { folder, packages } = await findPlugins(options);
  await withRecovery(folder, packages, (recovery) => recovery.restoreOriginals());
}

/** Listens only on this computer, so nothing else on the network can reach it. */
export async function startServer(options: StartOptions = {}): Promise<{
  url: string;
  stop: () => Promise<void>;
}> {
  const { port = 4310, webRoot } = options;
  let core = await startCore(options);
  const server = createServer(webRoot === undefined ? {} : { webRoot });
  recoveryPage(server, {
    core: () => core,
    restart: async () => {
      await core.stop();
      core = await startCore(options);
    },
  });
  server.addHook('onClose', () => core.stop());
  try {
    const url = await server.listen({ host: '127.0.0.1', port });
    return { url, stop: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}
