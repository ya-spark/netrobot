// The chat app is two files in the plugin's own folder, so a test in another process can use it.
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { definePlugin, healthy } from '@netro-runtime/plugin-sdk';

let stopped = false;

export default definePlugin('channels', {
  start: async ({ folder, store }) => ({
    ...healthy,
    file: async () => undefined,
    async *incoming() {
      stopped = false;
      for (let seen = 0; !stopped; await sleep(10)) {
        const lines = (await readFile(join(folder, 'in'), 'utf8').catch(() => '')).split('\n');
        for (const text of lines.slice(seen, -1)) {
          const at = new Date().toISOString();
          yield { chatId: 'chat-1', senderId: 'sam', senderName: 'Sam', text, files: [], at };
          seen++;
        }
      }
    },
    async send(scope, chatId, { text }, key) {
      if (await store.get(scope, 'sent', key)) return;
      await appendFile(join(folder, 'out'), `${text}\n`);
      await store.put(scope, 'sent', key, { chatId });
    },
  }),
  stop: async () => {
    stopped = true;
  },
});
