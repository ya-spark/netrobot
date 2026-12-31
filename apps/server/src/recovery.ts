import { randomBytes } from 'node:crypto';
import type { NetroBot } from '@netrobot/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { addresses, isPrivate, shared } from './sharing.js';

export interface RecoveryOptions {
  core: () => NetroBot;
  /** Stops every plugin, and starts again. */
  restart: () => Promise<void>;
}

// In a container, this computer's browser arrives from the container's own private network.
const isNear = (ip: string) =>
  process.env.NETROBOT_CONTAINER ? isPrivate(ip) : /^(::ffff:)?127\.|^::1$/.test(ip);

/**
 * True only for a browser on this computer. A page on another website can send requests to this
 * computer too, but those carry its own address, or a name that is not this computer's.
 */
export function isLocal({ ip, headers }: Pick<FastifyRequest, 'ip' | 'headers'>): boolean {
  if (!isNear(ip)) return false;
  // Something passed it on, so it may come from anywhere.
  if (headers['x-forwarded-for'] !== undefined || headers.forwarded !== undefined) return false;
  const { host, origin } = headers;
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? '')) return false;
  return origin === undefined || origin === `http://${host}`;
}

/** The addresses the owner gave in NETROBOT_PUBLIC_URL, such as "https://example.com/netrobot". */
export const publicUrls = (value = process.env.NETROBOT_PUBLIC_URL ?? ''): URL[] =>
  value
    .split(',')
    .map((one) => URL.parse(one.trim().replace(/\/+$/, '')))
    .filter((url): url is URL => url?.protocol === 'https:');

/**
 * The public address a request came in by, through a proxy on the same computer that adds HTTPS.
 * Without NETROBOT_PUBLIC_URL there is none. The proxy has to remove the address's path.
 */
export function publicAddress({
  ip,
  headers,
}: Pick<FastifyRequest, 'ip' | 'headers'>): URL | undefined {
  if (!isNear(ip) || headers['x-forwarded-proto'] !== 'https') return undefined;
  const { host, origin } = headers;
  return publicUrls().find(
    (url) => url.host === host && (origin === undefined || origin === url.origin),
  );
}

/** A browser on another device of the home network, once the owner turned that on. */
export function isShared({ headers, raw }: Pick<FastifyRequest, 'headers' | 'raw'>): boolean {
  if (!(shared in raw.socket)) return false;
  const { host = '', origin } = headers;
  // Only by this computer's own address, so that another website's name cannot reach it.
  if (!addresses().includes(host.replace(/:\d+$/, ''))) return false;
  return origin === undefined || origin === `https://${host}`;
}

/** The recovery page. It uses no plugin, and not even the web app, so it works without them. */
export function recoveryPage(server: FastifyInstance, { core, restart }: RecoveryOptions) {
  server.register(async (routes) => {
    routes.addHook('onRequest', async (request, reply) => {
      if (!isLocal(request)) {
        return reply
          .code(403)
          .type('text/plain')
          .send('The recovery page opens only on the computer that runs NetroBot.');
      }
    });

    routes.get('/recovery', async (_request, reply) => {
      const nonce = randomBytes(16).toString('base64');
      return reply
        .type('text/html')
        .header(
          'content-security-policy',
          `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
        )
        .header('cache-control', 'no-store')
        .send(page(nonce));
    });

    routes.register(async (guarded) => {
      const schema = {
        body: {
          type: 'object',
          required: ['code'],
          properties: { code: { type: 'string', maxLength: 100 } },
        },
      };
      // The code comes with every request, so there is no session that could be stolen.
      guarded.addHook('preHandler', async (request, reply) => {
        const { recovery } = core();
        if (await recovery.accepts((request.body as { code: string }).code)) return;
        const message = (await recovery.hasCode())
          ? 'That code is not right.'
          : 'There is no recovery code yet. Make one with the command "npm start -- recovery-code".';
        return reply.code(401).send({ message });
      });
      guarded.post('/api/recovery/status', { schema }, async () => ({ plugins: core().status() }));
      guarded.post('/api/recovery/restore', { schema }, async () => {
        await core().recovery.restoreOriginals();
        await restart();
        return { plugins: core().status() };
      });
    });
  });
}

const page = (nonce: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NetroBot recovery</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; }
  body { font: 1rem/1.5 system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; }
  label { display: block; font-weight: 600; }
  input { font: 1.1rem ui-monospace, monospace; width: 100%; box-sizing: border-box; padding: .5rem; margin: .25rem 0 1rem; }
  button { font: inherit; padding: .5rem 1rem; }
  li { margin: .25rem 0; }
</style>
</head>
<body>
<h1>NetroBot recovery</h1>
<p>Use this page if NetroBot does not work after a plugin was added or changed.</p>
<form id="open">
  <label for="code">Recovery code</label>
  <input id="code" autocomplete="off" spellcheck="false" required>
  <button>Open</button>
</form>
<section id="found" hidden>
  <h2>Plugins in use</h2>
  <ul id="plugins"></ul>
  <h2>Go back to the original plugins</h2>
  <p>NetroBot will use only the plugins it came with. The ones you added are turned off. They and their data are kept.</p>
  <button id="restore">Go back to the originals</button>
</section>
<p id="message" role="status"></p>
<script nonce="${nonce}">
  const $ = (id) => document.getElementById(id);
  const states = { active: 'works', installed: 'starts when it is needed', starting: 'is starting' };
  async function ask(what) {
    $('message').textContent = 'Please wait…';
    document.querySelectorAll('button').forEach((button) => (button.disabled = true));
    try {
      const response = await fetch('/api/recovery/' + what, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: $('code').value }),
      });
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.message);
      $('plugins').replaceChildren(...answer.plugins.map(({ id, state, problem }) => {
        const item = document.createElement('li');
        item.textContent = id + ' ' + (states[state] ?? 'does not work') + (problem ? '. ' + problem : '');
        return item;
      }));
      $('open').hidden = true;
      $('found').hidden = false;
      $('message').textContent = '';
      return true;
    } catch (error) {
      $('message').textContent = error.message;
      return false;
    } finally {
      document.querySelectorAll('button').forEach((button) => (button.disabled = false));
    }
  }
  $('open').addEventListener('submit', (event) => {
    event.preventDefault();
    ask('status');
  });
  $('restore').addEventListener('click', async () => {
    if (await ask('restore')) $('message').textContent = 'Done. NetroBot uses its original plugins again.';
  });
</script>
</body>
</html>
`;
