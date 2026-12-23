import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { ServerStatus } from '@netrobot/contracts';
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
}

/** Listens only on this computer, so nothing else on the network can reach it. */
export async function startServer({ port = 4310, ...options }: StartOptions = {}): Promise<{
  url: string;
  stop: () => Promise<void>;
}> {
  const server = createServer(options);
  const url = await server.listen({ host: '127.0.0.1', port });
  return { url, stop: () => server.close() };
}
