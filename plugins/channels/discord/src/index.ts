import {
  type Channel,
  type Core,
  definePlugin,
  healthy,
  type Incoming,
  PluginFailure,
  type Scope,
} from '@netro-runtime/plugin-sdk';
import { type Listening, listen } from './socket.js';

const api = 'https://discord.com/api/v10';
const gateway = 'wss://gateway.discord.gg';
/** The longest message Discord takes. */
const longest = 1900;
const largestFile = 20 * 1024 * 1024;
/**
 * Messages in servers, and direct messages. Discord gives the text of a message in a server only
 * if it mentions the bot, which is all that is read.
 */
const intents = (1 << 9) | (1 << 12);
/** Kinds of channels that are threads of another one. */
const threads = [10, 11, 12];
/** Links are not opened to show what is behind them. */
const noPreviews = 1 << 2;

type User = { id: string; username?: string; global_name?: string | null; bot?: boolean };

interface Message {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: User;
  content: string;
  timestamp: string;
  mentions?: User[];
  webhook_id?: string;
  attachments?: { filename: string; content_type?: string; size: number; url: string }[];
}

interface Press {
  id: string;
  token: string;
  type: number;
  channel_id?: string;
  guild_id?: string;
  user?: User;
  data?: { custom_id?: string };
}

type Payload = { op: number; s?: number | null; t?: string | null; d?: unknown };
type Session = { id: string; url: string; seq: number; bot: string };

export function parts(text: string): string[] {
  const found: string[] = [];
  let rest = text;
  while (rest.length > longest) {
    const line = rest.lastIndexOf('\n', longest);
    const at = line > longest / 2 ? line : longest;
    found.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n/, '');
  }
  return [...found, rest];
}

const called = (user: User) => user.global_name ?? user.username ?? '';

/** Shown letter by letter, so that nothing in it can look like something else. */
const exact = (text: string) => text.replace(/[\\*_~`|>#[\]()<:-]/g, '\\$&');

function discord(core: Core, stopped: AbortSignal): Channel {
  const places = new Map<string, { id: string; name: string }>();
  let session: Session | undefined;

  const wait = (ms: number) =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      stopped.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
    });

  async function call<T>(token: string, method: string, path: string, body?: object): Promise<T> {
    const form = body instanceof FormData;
    for (let tries = 1; ; tries++) {
      const response = await fetch(`${api}${path}`, {
        method,
        signal: AbortSignal.any([stopped, AbortSignal.timeout(40_000)]),
        headers: {
          authorization: `Bot ${token}`,
          'user-agent': 'DiscordBot (https://github.com/ya-spark/netrobot, 1.0.0)',
          ...(body && !form && { 'content-type': 'application/json' }),
        },
        ...(body && { body: form ? body : JSON.stringify(body) }),
      });
      const text = await response.text();
      const answer = (() => {
        try {
          return JSON.parse(text) as T & { message?: string; retry_after?: number };
        } catch {
          return undefined;
        }
      })();
      if (response.status === 429 && tries < 4) {
        await wait(Math.min(answer?.retry_after ?? 1, 60) * 1000);
        continue;
      }
      if (!response.ok) {
        const reason = answer?.message ?? `error ${response.status}`;
        throw new PluginFailure('unavailable', `Discord said: ${reason}`);
      }
      return answer as T;
    }
  }

  /** The channel a message is in, or the one that its thread belongs to. */
  async function placeOf(token: string, guildId: string, channelId: string) {
    const known = places.get(channelId);
    if (known) return known;
    type Found = { name?: string; type: number; parent_id?: string | null };
    let id = channelId;
    let found = await call<Found>(token, 'GET', `/channels/${id}`);
    if (threads.includes(found.type) && found.parent_id) {
      id = found.parent_id;
      // The owner allows the channel, and its threads come with it.
      found = await call<Found>(token, 'GET', `/channels/${id}`).catch(() => ({ type: 0 }));
    }
    const server = await call<{ name?: string }>(token, 'GET', `/guilds/${guildId}`).catch(
      () => undefined,
    );
    const place = { id, name: `#${found.name ?? id}${server?.name ? ` in ${server.name}` : ''}` };
    places.set(channelId, place);
    return place;
  }

  async function read(token: string, bot: string, payload: Payload): Promise<Incoming | undefined> {
    if (payload.t === 'INTERACTION_CREATE') {
      const press = payload.d as Press;
      if (press.type !== 3) return undefined;
      // Says that it arrived. The answer comes as a message.
      await call(token, 'POST', `/interactions/${press.id}/${press.token}/callback`, {
        type: 6,
      }).catch(() => {});
      const found = /^([ad]):(.+)$/.exec(press.data?.custom_id ?? '');
      // Only in a chat between one person and the bot.
      if (!found || press.guild_id || !press.user || !press.channel_id) return undefined;
      return {
        chatId: press.channel_id,
        senderId: press.user.id,
        senderName: called(press.user),
        text: '',
        files: [],
        at: new Date().toISOString(),
        answer: { approvalId: found[2]!, allow: found[1] === 'a' },
      };
    }
    if (payload.t !== 'MESSAGE_CREATE') return undefined;
    const message = payload.d as Message;
    if (message.author.bot || message.webhook_id) return undefined;
    const { guild_id: guildId, channel_id: chatId } = message;
    if (guildId && !message.mentions?.some(({ id }) => id === bot)) return undefined;
    return {
      chatId,
      ...(guildId && { place: await placeOf(token, guildId, chatId) }),
      senderId: message.author.id,
      senderName: called(message.author),
      text: message.content.replace(new RegExp(`<@!?${bot}>`, 'g'), '').trim(),
      files: [],
      at: new Date(message.timestamp).toISOString(),
      // Fetched only if the core lets this sender in.
      ...(message.attachments?.length && {
        attachments: message.attachments.map(({ filename, content_type: type, size, url }) =>
          JSON.stringify({ name: filename, type, size, url }),
        ),
      }),
    };
  }

  /** One connection, until Discord or the settings end it. It goes on where the last one was. */
  async function* connection(scope: Scope, token: string) {
    const before = session;
    const url = `${before?.url ?? gateway}/?v=10&encoding=json`;
    const socket: Listening<Payload> = await listen<Payload>(url, stopped);
    let beat: NodeJS.Timeout | undefined;
    let answered = true;
    const heartbeat = () => {
      // With no answer to the last one, the connection is dead. This code keeps the session.
      if (!answered) return socket.close(4000);
      answered = false;
      socket.send({ op: 1, d: session?.seq ?? null });
    };
    const looking = setInterval(() => {
      void core
        .secret(scope, 'token')
        .catch(() => undefined)
        .then((now) => {
          if (now !== token) socket.close();
        });
    }, 5000);
    try {
      for await (const payload of socket.messages) {
        if (payload.op === 10) {
          const { heartbeat_interval: every } = payload.d as { heartbeat_interval: number };
          beat = setTimeout(() => {
            heartbeat();
            beat = setInterval(heartbeat, every);
          }, every * Math.random());
          socket.send(
            before
              ? { op: 6, d: { token, session_id: before.id, seq: before.seq } }
              : {
                  op: 2,
                  d: {
                    token,
                    intents,
                    properties: { os: process.platform, browser: 'netrobot', device: 'netrobot' },
                  },
                },
          );
        } else if (payload.op === 11) answered = true;
        else if (payload.op === 1) socket.send({ op: 1, d: session?.seq ?? null });
        else if (payload.op === 7) socket.close(4000);
        else if (payload.op === 9) {
          if (payload.d !== true) session = undefined;
          await wait(1000 + Math.random() * 4000);
          socket.close(4000);
        } else if (payload.op === 0) {
          if (payload.t === 'READY') {
            const ready = payload.d as {
              session_id: string;
              resume_gateway_url: string;
              user: User;
            };
            // The token is sent there, so it must be a place of Discord.
            const at = new URL(ready.resume_gateway_url);
            const ok = at.protocol === 'wss:' && at.hostname.endsWith('.discord.gg');
            session = {
              id: ready.session_id,
              url: ok ? at.origin : gateway,
              seq: payload.s ?? 0,
              bot: ready.user.id,
            };
          }
          if (!session) continue;
          const incoming = await read(token, session.bot, payload).catch((error: unknown) => {
            core.log('warn', 'Could not read a message', { reason: (error as Error).message });
            return undefined;
          });
          if (incoming) yield incoming;
          // After it was handled, so that Discord sends it again if the connection ends.
          if (session && typeof payload.s === 'number') session.seq = payload.s;
        }
      }
    } finally {
      clearInterval(looking);
      clearTimeout(beat);
      socket.close();
    }
    const code = socket.closed() ?? 1000;
    // Closed for good: the token, or something in how it was asked, is wrong.
    if (code === 4004 || (code >= 4010 && code <= 4014)) {
      session = undefined;
      throw new PluginFailure('unavailable', `Discord refused the connection (${code}).`);
    }
    if (code === 1000 || code === 1001 || code === 4007 || code === 4009) session = undefined;
  }

  return {
    ...healthy,
    async *incoming(scope) {
      let last: string | undefined;
      while (!stopped.aborted) {
        const token = await core.secret(scope, 'token').catch(() => undefined);
        if (token !== last) session = undefined;
        last = token;
        if (!token) {
          await wait(3000);
          continue;
        }
        try {
          yield* connection(scope, token);
          await wait(1000);
        } catch (error) {
          if (stopped.aborted) return;
          core.log('warn', 'Could not reach Discord', { reason: (error as Error).message });
          await wait(10_000);
        }
      }
    },
    async file(scope, ref) {
      const { name, type, size, url } = JSON.parse(ref) as {
        name: string;
        type?: string;
        size: number;
        url: string;
      };
      if (new URL(url).origin !== 'https://cdn.discordapp.com') return undefined;
      if (size > largestFile) return undefined;
      const response = await fetch(url, { signal: stopped, redirect: 'error' });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!response.ok || bytes.length > largestFile) return undefined;
      async function* once() {
        yield bytes;
      }
      const kept = { name, type: type ?? 'application/octet-stream' };
      return (await core.files.save(scope, kept, once())).id;
    },
    async send(scope, chatId, { text, files = [], approvalId }, key) {
      if (await core.store.get(scope, 'sent', key)) return;
      const token = await core.secret(scope, 'token');
      const path = `/channels/${chatId}/messages`;
      // An agent never calls anyone by mentioning them.
      const always = { allowed_mentions: { parse: [] }, flags: noPreviews };
      const pieces =
        approvalId === undefined ? parts(text) : parts(text).flatMap((one) => parts(exact(one)));
      for (const piece of pieces) {
        await call(token, 'POST', path, { ...always, content: piece.trim() ? piece : '(empty)' });
      }
      if (approvalId !== undefined) {
        const button = (label: string, style: number, id: string) => ({
          type: 2,
          label,
          style,
          custom_id: id,
        });
        await call(token, 'POST', path, {
          ...always,
          content: 'Allow this?',
          components: [
            {
              type: 1,
              components: [
                button('Allow once', 3, `a:${approvalId}`),
                button('Deny', 4, `d:${approvalId}`),
              ],
            },
          ],
        });
      }
      for (const id of files) {
        const info = await core.files.info(scope, id);
        if (!info) continue;
        const bytes: Uint8Array[] = [];
        for await (const chunk of core.files.read(scope, id)) bytes.push(chunk);
        const form = new FormData();
        form.set('payload_json', JSON.stringify(always));
        form.set('files[0]', new Blob([Buffer.concat(bytes)], { type: info.type }), info.name);
        await call(token, 'POST', path, form);
      }
      await core.store.put(scope, 'sent', key, true);
    },
  };
}

let stopping = new AbortController();

export default definePlugin('channels', {
  async start(core) {
    stopping = new AbortController();
    return discord(core, stopping.signal);
  },
  async stop() {
    stopping.abort();
  },
});
