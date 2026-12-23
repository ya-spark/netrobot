import { examples } from '@netrobot/plugin-sdk/examples';

const good = examples.memory();

/** Works until it is asked about a crash. */
export default {
  ...good,
  async start(core) {
    const memory = await good.start(core);
    return {
      ...memory,
      async recall(scope, about, limit) {
        if (about === 'crash') process.exit(1);
        return memory.recall(scope, about, limit);
      },
    };
  },
};
