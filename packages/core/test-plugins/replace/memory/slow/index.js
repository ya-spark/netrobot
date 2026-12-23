import { examples } from '@netrobot/plugin-sdk/examples';

const good = examples.memory();

/** Takes its time to save. */
export default {
  ...good,
  async start(core) {
    const memory = await good.start(core);
    return {
      ...memory,
      async save(scope, item) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return memory.save(scope, item);
      },
    };
  },
};
