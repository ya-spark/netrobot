import { definePlugin } from '@netrobot/plugin-sdk';

export default definePlugin('automation', {
  start: async () => {
    throw new Error('The secret is hunter2');
  },
  stop: async () => {},
});
