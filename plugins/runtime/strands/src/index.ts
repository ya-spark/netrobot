import { type Engine, notDone, runtimePlugin } from '@netrobot/plugin-sdk/agent';
import { advance } from './agent.js';
import { load, save, settled } from './state.js';

const engine: Engine = {
  advance,

  async redirect(run, thread, next, message) {
    const state = await load(run, thread);
    if (!state) return false;
    await save(run, next, {
      messages: [...settled(state, notDone), message],
      steps: state.steps,
      allowed: state.allowed,
    });
    return true;
  },

  async atLimit(run, thread) {
    return (await load(run, thread))?.limit === true;
  },
};

export function strands() {
  return runtimePlugin(
    () => engine,
    () => {
      // Nothing is traced or sent anywhere, whatever the computer's variables say.
      process.env['OTEL_SDK_DISABLED'] = 'true';
    },
  );
}

export default strands();
