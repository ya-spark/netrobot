import { EventEmitter, on } from 'node:events';
import type { Channel, Core, Incoming } from '../index.js';
import { healthy } from '../index.js';

/** Stands in for a chat app. */
export class ExampleChatApp {
  readonly sent: string[] = [];
  readonly waiting: Incoming[] = [];
  readonly changed = new EventEmitter();

  write(text: string) {
    this.waiting.push({
      chatId: 'chat-1',
      senderId: 'person-1',
      senderName: 'Sam',
      text,
      files: [],
      at: new Date().toISOString(),
    });
    this.changed.emit('message');
  }
}

export async function exampleChannel(core: Core, app: ExampleChatApp): Promise<Channel> {
  return {
    ...healthy,
    file: async () => undefined,
    async *incoming() {
      while (true) {
        const next = app.waiting.shift();
        if (next) yield next;
        else await once(app.changed);
      }
    },
    async send(scope, chatId, { text }, key) {
      const sent = await core.store.get(scope, 'sent', key);
      if (sent !== undefined) return;
      app.sent.push(text);
      await core.store.put(scope, 'sent', key, { chatId });
    },
  };
}

async function once(emitter: EventEmitter) {
  for await (const _ of on(emitter, 'message')) return;
}
