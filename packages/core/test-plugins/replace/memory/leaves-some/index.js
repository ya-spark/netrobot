import { examples } from '@netrobot/plugin-sdk/examples';

const good = examples.memory();

/** Cannot take anything sensitive, and says so. */
export default {
  ...good,
  async start(core) {
    const memory = await good.start(core);
    return {
      ...memory,
      async import(scope, items) {
        const left = [];
        const taken = (async function* () {
          for await (const item of items) {
            if (item.sensitive) left.push({ id: item.id, reason: 'It is sensitive.' });
            else yield item;
          }
        })();
        const { moved } = await memory.import(scope, taken);
        return { moved, left };
      },
    };
  },
};
