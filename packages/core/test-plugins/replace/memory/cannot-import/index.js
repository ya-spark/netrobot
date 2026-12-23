import { examples } from '@netrobot/plugin-sdk/examples';

const good = examples.memory();

/** Breaks halfway. */
export default {
  ...good,
  async start(core) {
    const memory = await good.start(core);
    return {
      ...memory,
      async import(scope, items) {
        await memory.import(
          scope,
          (async function* () {
            for await (const item of items) {
              yield item;
              break;
            }
          })(),
        );
        process.exit(1);
      },
    };
  },
};
