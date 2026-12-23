import { examples } from '@netrobot/plugin-sdk/examples';

const good = examples.memory();

export default {
  ...good,
  async start() {
    throw new Error('Never works');
  },
};
