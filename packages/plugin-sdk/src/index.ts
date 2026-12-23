/** Everything a plugin author needs. A plugin imports this package, and never another plugin. */
import type { Plugin, PluginType } from '@netrobot/contracts';

export * from '@netrobot/contracts';

/** Gives a plugin its types. Export the result as the default of the entry file. */
export function definePlugin<T extends PluginType>(_type: T, plugin: Plugin<T>): Plugin<T> {
  return plugin;
}

/** The two calls every plugin has, for one that has nothing to report. */
export const healthy = {
  health: () => Promise.resolve({ ok: true }),
  features: () => Promise.resolve([] as string[]),
};
