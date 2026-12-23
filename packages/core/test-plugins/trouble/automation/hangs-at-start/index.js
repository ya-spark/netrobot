import { definePlugin } from '@netrobot/plugin-sdk';

export default definePlugin('automation', {
  start: () => new Promise(() => {}),
  stop: async () => {},
});
