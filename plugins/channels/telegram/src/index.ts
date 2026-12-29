import {
  type Channel,
  type Core,
  definePlugin,
  healthy,
  type Incoming,
  PluginFailure,
  type Scope,
} from '@netro-runtime/plugin-sdk';

/** The longest message Telegram takes. */
const longest = 4000;
const largestFile = 20 * 1024 * 1024;

interface Update {
  update_id: number;
  message?: {
    date: number;
    chat: { id: number; type: string };
    from?: { id: number; first_name?: string; username?: string };
    text?: string;
    caption?: string;
    document?: { file_id: string; file_name?: string; mime_type?: string };
    photo?: { file_id: string }[];
  };
  callback_query?: {
    id: string;
    data?: string;
    from: { id: number; first_name?: string };
    message?: { chat: { id: number; type: string } };
  };
}

function parts(text: string): string[] {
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

function telegram(core: Core, stopped: AbortSignal): Channel {
  async function call<T>(token: string, method: string, body: object | FormData): Promise<T> {
    const form = body instanceof FormData;
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      signal: AbortSignal.any([stopped, AbortSignal.timeout(40_000)]),
      ...(!form && { headers: { 'content-type': 'application/json' } }),
      body: form ? body : JSON.stringify(body),
    });
    const answer = (await response.json()) as {
      ok: boolean;
      result: T;
      description?: string;
    };
    if (!answer.ok) {
      throw new PluginFailure('unavailable', `Telegram said: ${answer.description ?? 'no'}`);
    }
    return answer.result;
  }

  const wait = (ms: number) =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      stopped.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
    });

  async function save(scope: Scope, token: string, ref: string) {
    const { id, name, type } = JSON.parse(ref) as { id: string; name: string; type: string };
    const { file_path: path } = await call<{ file_path?: string }>(token, 'getFile', {
      file_id: id,
    });
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${path ?? ''}`, {
      signal: stopped,
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!response.ok || bytes.length > largestFile) return undefined;
    async function* once() {
      yield bytes;
    }
    return (await core.files.save(scope, { name, type }, once())).id;
  }

  async function read(token: string, update: Update): Promise<Incoming | undefined> {
    const press = update.callback_query;
    if (press) {
      await call(token, 'answerCallbackQuery', { callback_query_id: press.id }).catch(() => {});
      const found = /^([ad]):(.+)$/.exec(press.data ?? '');
      if (!found || press.message?.chat.type !== 'private') return undefined;
      return {
        chatId: String(press.message.chat.id),
        senderId: String(press.from.id),
        senderName: press.from.first_name ?? '',
        text: '',
        files: [],
        at: new Date().toISOString(),
        answer: { approvalId: found[2]!, allow: found[1] === 'a' },
      };
    }
    const message = update.message;
    // Only a chat between one person and the bot, so the sender is who the chat is with.
    if (!message?.from || message.chat.type !== 'private') return undefined;
    const sent = message.document
      ? {
          id: message.document.file_id,
          name: message.document.file_name ?? 'file',
          type: message.document.mime_type ?? 'application/octet-stream',
        }
      : message.photo?.length
        ? { id: message.photo.at(-1)!.file_id, name: 'photo.jpg', type: 'image/jpeg' }
        : undefined;
    const incoming: Incoming = {
      chatId: String(message.chat.id),
      senderId: String(message.from.id),
      senderName: message.from.first_name ?? message.from.username ?? '',
      text: message.text ?? message.caption ?? '',
      files: [],
      at: new Date(message.date * 1000).toISOString(),
      // Fetched only if the core lets this sender in.
      ...(sent && { attachments: [JSON.stringify(sent)] }),
    };
    return incoming;
  }

  return {
    ...healthy,
    async *incoming(scope) {
      while (!stopped.aborted) {
        const token = await core.secret(scope, 'token').catch(() => undefined);
        if (!token) {
          await wait(3000);
          continue;
        }
        try {
          const saved = await core.store.get(scope, 'state', 'offset');
          const updates = await call<Update[]>(token, 'getUpdates', {
            timeout: 25,
            allowed_updates: ['message', 'callback_query'],
            ...(typeof saved === 'number' && { offset: saved }),
          });
          for (const update of updates) {
            const incoming = await read(token, update);
            if (incoming) yield incoming;
            // After it was handled, so that nothing is lost when NetroBot stops.
            await core.store.put(scope, 'state', 'offset', update.update_id + 1);
          }
        } catch (error) {
          if (stopped.aborted) return;
          core.log('warn', 'Could not reach Telegram', { reason: (error as Error).message });
          await wait(10_000);
        }
      }
    },
    file: async (scope, ref) => save(scope, await core.secret(scope, 'token'), ref),
    async send(scope, chatId, { text, files = [], approvalId }, key) {
      if (await core.store.get(scope, 'sent', key)) return;
      const token = await core.secret(scope, 'token');
      const pieces = parts(text);
      for (const [at, piece] of pieces.entries()) {
        const buttons = approvalId !== undefined && at === pieces.length - 1;
        await call(token, 'sendMessage', {
          chat_id: chatId,
          text: piece || '(empty)',
          ...(buttons && {
            reply_markup: {
              inline_keyboard: [
                [
                  { text: 'Allow once', callback_data: `a:${approvalId}` },
                  { text: 'Deny', callback_data: `d:${approvalId}` },
                ],
              ],
            },
          }),
        });
      }
      for (const id of files) {
        const info = await core.files.info(scope, id);
        if (!info) continue;
        const bytes: Uint8Array[] = [];
        for await (const chunk of core.files.read(scope, id)) bytes.push(chunk);
        const form = new FormData();
        form.set('chat_id', chatId);
        form.set('document', new Blob([Buffer.concat(bytes)], { type: info.type }), info.name);
        await call(token, 'sendDocument', form);
      }
      await core.store.put(scope, 'sent', key, true);
    },
  };
}

let stopping = new AbortController();

export default definePlugin('channels', {
  async start(core) {
    stopping = new AbortController();
    return telegram(core, stopping.signal);
  },
  async stop() {
    stopping.abort();
  },
});
