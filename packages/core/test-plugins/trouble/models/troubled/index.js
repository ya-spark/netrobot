import { definePlugin, healthy } from '@netrobot/plugin-sdk';

/** What it does depends on the model it is asked for. */
export default definePlugin('models', {
  start: async ({ use }) => ({
    ...healthy,
    list: async () => [
      { id: String(process.pid), name: 'Process', local: true, tools: false, contextTokens: 1 },
    ],
    async *run(scope, { model }) {
      if (model === 'crash') process.exit(1);
      if (model === 'reach') await use('memory');
      if (model === 'secret')
        yield { type: 'text', text: process.env.NETROBOT_TEST_SECRET ?? 'none' };
      while (model === 'endless') yield { type: 'text', text: '.' };
      yield { type: 'end', reason: 'done', inputTokens: 1, outputTokens: 1 };
    },
    async features() {
      // Blocks the whole process, as an endless loop would.
      while (true);
    },
  }),
  stop: async () => {},
});
