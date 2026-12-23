import { definePlugin, healthy } from '@netrobot/plugin-sdk';

export default definePlugin('automation', {
  start: async () => ({ ...healthy, list: async () => [] }),
  stop: async () => {},
});
