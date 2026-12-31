import { readFileSync } from 'node:fs';
import { firstPassword } from '@netro-auth/core';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { PluginFailure } from '@netro-runtime/contracts';
import type { ServerStatus } from '@netrobot/api';
import {
  type BadPackage,
  bringOldPlugins,
  dataFolder,
  openDatabase,
  prepareFolder,
  restore,
  snapshot,
  NetroBot,
  type PluginPackage,
  originals,
  readPackages,
  withRecovery,
} from '@netrobot/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { api, owner } from './api.js';
import type { CodeOptions } from './code.js';
import { recoveryPage } from './recovery.js';
import { writeFile } from 'node:fs/promises';
import { preparePython } from './python-tools.js';
import { isRunning, markRunning } from './running.js';
import { Sharing } from './sharing.js';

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
  server.addHook('onSend', async (_request, reply) => {
    // Nothing loads from, or runs from, anywhere but NetroBot itself.
    if (!reply.hasHeader('content-security-policy')) {
      reply.header(
        'content-security-policy',
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
    }
    reply.header('x-content-type-options', 'nosniff');
  });
  return server;
}

export interface StartOptions extends ServerOptions {
  port?: number;
  /** The port other devices on the home network use, when the owner lets them. */
  networkPort?: number;
  /** Where everything that belongs to the user is kept. */
  data?: string;
  /** A folder of plugins to use instead of those that come with NetroBot, for tests. */
  bundled?: string;
  /** Another program in place of Netro Code, for tests. */
  code?: Partial<CodeOptions>;
}

/** Every plugin that can be used, and what is wrong with the others. */
async function findPlugins({ data, bundled }: Pick<StartOptions, 'data' | 'bundled'>) {
  const folder = dataFolder(data);
  await bringOldPlugins(folder);
  const found = [
    ...(bundled ? await readPackages(bundled, { bundled: true }) : await originals()),
    ...(await readPackages(folder.plugins, { bundled: false })),
  ];
  const packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  const bad = found.filter((item): item is BadPackage => 'problems' in item);
  return { folder, packages, bad };
}

async function startCore(options: StartOptions): Promise<NetroBot> {
  const { folder, packages, bad } = await findPlugins(options);
  // The launcher of a download names the folder where other versions go.
  const versions = process.env.NETROBOT_VERSIONS;
  const system = { win32: 'windows', darwin: 'macos', linux: 'linux' }[String(process.platform)];
  const core = await NetroBot.start({
    folder,
    packages,
    version,
    ...(versions && { installed: { versions, platform: `${system}-${process.arch}` } }),
  });
  // The first agent is made once. NetroBot still starts if that cannot be done.
  await core.firstAgent(core.scopes.make(owner)).catch((error: unknown) => {
    core.log('warn', 'core', 'Could not make the first agent', { reason: String(error) });
  });
  await core.main.rename(core.scopes.make(owner)).catch((error: unknown) => {
    core.log('warn', 'core', 'Could not rename the main assistant', { reason: String(error) });
  });
  await core.gateways.default(core.scopes.make(owner)).catch((error: unknown) => {
    core.log('warn', 'core', 'Could not make the default gateway', { reason: String(error) });
  });
  await core.gateways.rename(core.scopes.make(owner)).catch((error: unknown) => {
    core.log('warn', 'core', 'Could not rename the default gateway', { reason: String(error) });
  });
  // For those who set NetroBot up before there were any.
  await core.starterSkills(core.scopes.make(owner));
  for (const item of bad) {
    core.log('error', 'core', `The plugin in ${item.folder} cannot be used`, item.problems);
  }
  return core;
}

/** Makes one backup file in a folder, also while NetroBot runs. */
export async function backUpNow(to: string | undefined, data?: string): Promise<string> {
  const folder = dataFolder(data);
  await prepareFolder(folder);
  const db = await openDatabase(folder.database);
  try {
    return await snapshot(db, folder, to ?? folder.backups);
  } finally {
    await db.destroy();
  }
}

/** Puts a backup in place of the data, unless NetroBot is running and would go on with the old. */
export async function restoreBackup(file: string, data?: string) {
  const folder = dataFolder(data);
  if (isRunning(folder.root)) {
    throw new PluginFailure(
      'not_allowed',
      'NetroBot is running on this data, so nothing was changed. Stop it, and then restore the backup. Or restore it in NetroBot, under Settings.',
    );
  }
  return restore(file, folder);
}

/** Sets a forgotten password, and signs every browser out. Nothing else changes. */
export async function resetPassword(
  password: string,
  options: Pick<StartOptions, 'data' | 'bundled'> = {},
) {
  const { folder, packages } = await findPlugins(options);
  await NetroBot.resetPassword({ folder, packages }, password);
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

/** Listens only on this computer, unless the owner lets the home network in. */
export async function startServer(options: StartOptions = {}): Promise<{
  url: string;
  stop: () => Promise<void>;
}> {
  const { port = 4310, webRoot } = options;
  // Says at once what is wrong with NETRO_PASSWORD, and not only when someone signs in.
  firstPassword();
  const folder = dataFolder(options.data);
  await prepareFolder(folder);
  await preparePython(folder.pluginData);
  const stopped = markRunning(folder.root);
  let core = await startCore(options).catch((error: unknown) => {
    stopped();
    throw error;
  });
  const server = createServer(webRoot === undefined ? {} : { webRoot });
  let sharing: Sharing | undefined;
  api(
    server,
    () => core,
    version,
    () => sharing,
    {
      async restore(file) {
        await core.stop();
        try {
          // What is there now is kept, in case the wrong backup was chosen.
          await backUpNow(undefined, options.data);
          return await restore(file, folder);
        } finally {
          core = await startCore(options);
        }
      },
    },
    options.code,
    folder.pluginData,
  );
  recoveryPage(server, {
    core: () => core,
    restart: async () => {
      await core.stop();
      core = await startCore(options);
    },
  });
  server.addHook('preClose', async () => sharing?.set(false));
  server.addHook('onClose', async () => {
    await core.stop();
    stopped();
  });
  try {
    // Inside a container it must listen on every address; the container publishes it to
    // this computer only.
    const host = process.env.NETROBOT_CONTAINER ? '0.0.0.0' : '127.0.0.1';
    const url = await server.listen({ host, port });
    // Tells the launcher that this version started.
    if (process.env.NETROBOT_READY) await writeFile(process.env.NETROBOT_READY, version);
    const networkPort = options.networkPort ?? (port === 0 ? 0 : port + 1);
    sharing = new Sharing(server, dataFolder(options.data).root, networkPort);
    if (await core.shared()) {
      await sharing.set(true).catch((error: unknown) => {
        core.log('warn', 'core', 'Could not open to the home network', { reason: String(error) });
      });
    }
    return { url: url.replace('0.0.0.0', '127.0.0.1'), stop: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}
