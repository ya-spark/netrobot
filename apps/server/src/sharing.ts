import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { generate } from 'selfsigned';

/** Set on a connection that came in through the home network's listener. */
export const shared = Symbol('shared');

/** Addresses that only a home or office network uses, never the internet. */
export const isPrivate = (ip: string) =>
  /^(::ffff:)?(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)|^::1$|^f[cd]|^fe80:/i.test(ip);

/** This computer's own addresses on the network. */
export const addresses = () =>
  Object.values(networkInterfaces())
    .flat()
    .filter((one) => one && one.family === 'IPv4' && !one.internal && isPrivate(one.address))
    .map((one) => one!.address);

/** Made once, on this computer, and kept beside the user's data. */
async function certificate(folder: string): Promise<{ key: string; cert: string }> {
  const file = join(folder, 'network-certificate.json');
  const before = await readFile(file, 'utf8').catch(() => undefined);
  if (before) return JSON.parse(before) as { key: string; cert: string };
  const years = 5 * 365 * 24 * 60 * 60_000;
  const made = await generate([{ name: 'commonName', value: 'NetroBot' }], {
    keyType: 'ec',
    notAfterDate: new Date(Date.now() + years),
  });
  const kept = { key: made.private, cert: made.cert };
  await writeFile(file, JSON.stringify(kept), { mode: 0o600 });
  return kept;
}

/**
 * The listener for other devices on the home network. It is encrypted, with a certificate made
 * here, so each device warns once. Connections from outside such a network are dropped.
 */
export class Sharing {
  private listener: Server | undefined;

  constructor(
    private readonly server: FastifyInstance,
    private readonly folder: string,
    private readonly port: number,
  ) {}

  /** The addresses to open on another device, or none while it is off. */
  links(): string[] {
    const at = this.listener?.address();
    if (!at || typeof at === 'string') return [];
    return addresses().map((address) => `https://${address}:${at.port}`);
  }

  async set(on: boolean): Promise<void> {
    if (on === (this.listener !== undefined)) return;
    if (!on) {
      const closing = this.listener!;
      this.listener = undefined;
      closing.closeAllConnections();
      await new Promise((done) => closing.close(done));
      return;
    }
    const listener = createServer(await certificate(this.folder), (request, reply) => {
      this.server.server.emit('request', request, reply);
    });
    listener.on('secureConnection', (socket) => {
      if (!isPrivate(socket.remoteAddress ?? '')) socket.destroy();
      else Object.assign(socket, { [shared]: true });
    });
    await new Promise<void>((done, failed) => {
      listener.once('error', failed);
      listener.listen(this.port, '0.0.0.0', done);
    });
    this.listener = listener;
  }
}
