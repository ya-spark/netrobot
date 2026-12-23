import { examples } from '@netrobot/plugin-sdk/examples';

/** Changes every memory, and leaves its other fields alone. */
const change = (edit) => async (store, scope) => {
  for (const { id, value } of (await store.find(scope, 'memories', {})).items) {
    await store.put(scope, 'memories', id, { ...value, text: edit(value.text) });
  }
};

export default {
  ...examples.memory(),
  migrations: [
    { to: 2, up: change((text) => `${text}!`), down: change((text) => text.slice(0, -1)) },
  ],
};
