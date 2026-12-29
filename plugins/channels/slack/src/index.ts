import {
  type Channel,
  type Core,
  definePlugin,
  healthy,
  type Incoming,
  type Json,
  PluginFailure,
  type Scope,
} from '@netro-runtime/plugin-sdk';
import { type Listening, listen } from './socket.js';

/** Slack takes 12,000 characters of Markdown in a message, and 4,000 of plain text. */
const longest = { markdown: 11_000, plain: 3500 };
const largestFile = 20 * 1024 * 1024;
/** A lost connection is not always noticed, so a new one is made now and then. */
const longestConnection = 15 * 60_000;

type Tokens = { bot: string; app: string };
type Place = { channel: string; thread_ts?: string };

interface Event {
  type: string;
  subtype?: string;
  channel_type?: string;
  channel: string;
  user?: string;
  bot_id?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
  files?: { name?: string; mimetype?: string; size?: number; url_private_download?: string }[];
}

export interface Envelope {
  type: string;
  envelope_id?: string;
  payload?: {
    event_id?: string;
    event?: Event;
    authorizations?: { user_id: string }[];
    type?: string;
    user?: { id: string; name?: string };
    channel?: { id: string };
    actions?: { value?: string }[];
  };
}

export function parts(text: string, longest: number): string[] {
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

/** What Slack writes in codes, as the person saw it. */
const plain = (text: string, bot: string | undefined) =>
  text
    .replaceAll(`<@${bot}>`, '')
    .replace(/<((?:https?|mailto):[^|>]+)(?:\|[^>]*)?>/g, '$1')
    .replace(/<#[^|>]+\|([^>]+)>/g, '#$1')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .trim();

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** An agent never calls everyone in a channel. */
const quiet = (text: string) => text.replace(/<!(\w+)[^>]*>/g, '@\u200b$1');

function slack(core: Core, stopped: AbortSignal): Channel {
  const names = new Map<string, string>();

  async function call<T>(token: string, method: string, body: Record<string, Json>): Promise<T> {
    const form = new URLSearchParams();
    for (const [name, value] of Object.entries(body)) {
      form.set(name, typeof value === 'string' ? value : JSON.stringify(value));
    }
    for (let tries = 1; ; tries++) {
      const response = await fetch(`https://slack.com/api/${method}`, {
        method: 'POST',
        signal: AbortSignal.any([stopped, AbortSignal.timeout(40_000)]),
        headers: { authorization: `Bearer ${token}` },
        body: form,
      });
      if (response.status === 429 && tries < 4) {
        await wait(Math.min(Number(response.headers.get('retry-after')) || 1, 60) * 1000);
        continue;
      }
      const answer = (await response.json()) as T & { ok: boolean; error?: string };
      if (!answer.ok) throw new PluginFailure('unavailable', `Slack said: ${answer.error ?? 'no'}`);
      return answer;
    }
  }

  const wait = (ms: number) =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      stopped.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
    });

  async function tokens(scope: Scope): Promise<Tokens | undefined> {
    const [bot, app] = await Promise.all(
      ['botToken', 'appToken'].map((name) => core.secret(scope, name).catch(() => undefined)),
    );
    return bot && app ? { bot, app } : undefined;
  }

  /** The name of a person or a channel, or its id if Slack does not say. */
  async function nameOf(id: string, find: () => Promise<string | undefined>) {
    const known = names.get(id);
    if (known !== undefined) return known;
    const name = await find().catch(() => undefined);
    if (name) names.set(id, name);
    return name || id;
  }
  const person = (token: string, user: string) =>
    nameOf(user, async () => {
      const found = await call<{ user: { real_name?: string; name?: string } }>(
        token,
        'users.info',
        { user },
      );
      return found.user.real_name ?? found.user.name;
    });
  const channel = (token: string, id: string) =>
    nameOf(id, async () => {
      const found = await call<{ channel: { name?: string } }>(token, 'conversations.info', {
        channel: id,
      });
      return found.channel.name && `#${found.channel.name}`;
    });

  async function read(token: string, { type, payload }: Envelope): Promise<Incoming | undefined> {
    if (type === 'interactive' && payload?.type === 'block_actions') {
      const found = /^([ad]):(.+)$/.exec(payload.actions?.[0]?.value ?? '');
      // Only in a chat between one person and the bot.
      if (!found || !payload.user || !payload.channel?.id.startsWith('D')) return undefined;
      return {
        chatId: payload.channel.id,
        senderId: payload.user.id,
        senderName: payload.user.name ?? '',
        text: '',
        files: [],
        at: new Date().toISOString(),
        answer: { approvalId: found[2]!, allow: found[1] === 'a' },
      };
    }
    const event = payload?.event;
    if (type !== 'events_api' || !event?.user || event.bot_id) return undefined;
    if (event.subtype && event.subtype !== 'file_share') return undefined;
    const direct = event.type === 'message' && event.channel_type === 'im';
    if (!direct && event.type !== 'app_mention') return undefined;
    // In a channel, the answer always goes in a thread, so that each question keeps to its own.
    const thread = event.thread_ts ?? (direct ? undefined : event.ts);
    return {
      chatId: thread ? `${event.channel}:${thread}` : event.channel,
      ...(!direct && { place: { id: event.channel, name: await channel(token, event.channel) } }),
      senderId: event.user,
      senderName: await person(token, event.user),
      text: plain(event.text ?? '', payload?.authorizations?.[0]?.user_id),
      files: [],
      at: new Date(Number(event.ts) * 1000).toISOString(),
      // Fetched only if the core lets this sender in.
      ...(event.files?.length && {
        attachments: event.files.map(({ name, mimetype, size, url_private_download: url }) =>
          JSON.stringify({ name, type: mimetype, size, url }),
        ),
      }),
    };
  }

  /** One connection, until Slack or the settings end it. */
  async function* connection(scope: Scope, given: Tokens, seen: Set<string>) {
    const { url } = await call<{ url: string }>(given.app, 'apps.connections.open', {});
    const socket: Listening<Envelope> = await listen<Envelope>(url, stopped);
    const end = Date.now() + longestConnection;
    const looking = setInterval(() => {
      void tokens(scope).then((now) => {
        const same = now?.bot === given.bot && now.app === given.app;
        if (!same || Date.now() > end) socket.close();
      });
    }, 5000);
    try {
      for await (const envelope of socket.messages) {
        // Said at once, or Slack sends it again.
        if (envelope.envelope_id) socket.send({ envelope_id: envelope.envelope_id });
        if (envelope.type === 'disconnect') {
          socket.close();
          continue;
        }
        const id = envelope.payload?.event_id ?? envelope.envelope_id;
        if (id === undefined || seen.has(id)) continue;
        seen.add(id);
        if (seen.size > 1000) seen.delete(seen.values().next().value!);
        const incoming = await read(given.bot, envelope);
        if (incoming) yield incoming;
      }
    } finally {
      clearInterval(looking);
      socket.close();
    }
  }

  async function upload(token: string, scope: Scope, to: Place, id: string) {
    const info = await core.files.info(scope, id);
    if (!info) return;
    const bytes: Uint8Array[] = [];
    for await (const chunk of core.files.read(scope, id)) bytes.push(chunk);
    const whole = Buffer.concat(bytes);
    const place = await call<{ upload_url: string; file_id: string }>(
      token,
      'files.getUploadURLExternal',
      { filename: info.name, length: whole.length },
    );
    const sent = await fetch(place.upload_url, { method: 'POST', body: whole, signal: stopped });
    if (!sent.ok) throw new PluginFailure('unavailable', 'Slack did not take a file.');
    await call(token, 'files.completeUploadExternal', {
      files: [{ id: place.file_id, title: info.name }],
      channel_id: to.channel,
      ...(to.thread_ts !== undefined && { thread_ts: to.thread_ts }),
    });
  }

  return {
    ...healthy,
    async *incoming(scope) {
      const seen = new Set<string>();
      while (!stopped.aborted) {
        const given = await tokens(scope);
        if (!given) {
          await wait(3000);
          continue;
        }
        try {
          yield* connection(scope, given, seen);
        } catch (error) {
          if (stopped.aborted) return;
          core.log('warn', 'Could not reach Slack', { reason: (error as Error).message });
          await wait(10_000);
        }
      }
    },
    async file(scope, ref) {
      const { name, type, size, url } = JSON.parse(ref) as {
        name?: string;
        type?: string;
        size?: number;
        url?: string;
      };
      // The token goes to Slack alone, also when a file that is kept elsewhere is shared.
      if (!url || new URL(url).origin !== 'https://files.slack.com') return undefined;
      if ((size ?? 0) > largestFile) return undefined;
      const response = await fetch(url, {
        signal: stopped,
        redirect: 'error',
        headers: { authorization: `Bearer ${await core.secret(scope, 'botToken')}` },
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!response.ok || bytes.length > largestFile) return undefined;
      async function* once() {
        yield bytes;
      }
      const kept = { name: name ?? 'file', type: type ?? 'application/octet-stream' };
      return (await core.files.save(scope, kept, once())).id;
    },
    async send(scope, chatId, { text, files = [], approvalId }, key) {
      if (await core.store.get(scope, 'sent', key)) return;
      const token = await core.secret(scope, 'botToken');
      const [channel = '', thread] = chatId.split(':');
      // Nothing is fetched from a link, as that alone could tell its owner something.
      const to = {
        channel,
        ...(thread !== undefined && { thread_ts: thread }),
        unfurl_links: false,
        unfurl_media: false,
      };
      if (approvalId === undefined) {
        for (const piece of parts(quiet(text), longest.markdown)) {
          await call(token, 'chat.postMessage', { ...to, markdown_text: piece || '(empty)' });
        }
      } else {
        // Exactly as it is, so that nothing in it can look like something else.
        for (const piece of parts(text, longest.plain)) {
          await call(token, 'chat.postMessage', {
            ...to,
            text: escaped(piece) || '(empty)',
            mrkdwn: false,
          });
        }
        const button = (words: string, value: string) => ({
          type: 'button',
          action_id: value.slice(0, 1),
          text: { type: 'plain_text', text: words },
          value,
        });
        await call(token, 'chat.postMessage', {
          ...to,
          text: 'Allow this?',
          blocks: [
            { type: 'section', text: { type: 'plain_text', text: 'Allow this?' } },
            {
              type: 'actions',
              elements: [
                button('Allow once', `a:${approvalId}`),
                button('Deny', `d:${approvalId}`),
              ],
            },
          ],
        });
      }
      for (const id of files) await upload(token, scope, to, id);
      await core.store.put(scope, 'sent', key, true);
    },
  };
}

let stopping = new AbortController();

export default definePlugin('channels', {
  async start(core) {
    stopping = new AbortController();
    return slack(core, stopping.signal);
  },
  async stop() {
    stopping.abort();
  },
});
