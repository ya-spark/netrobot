import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginTypes } from '@netro-runtime/contracts';
import {
  type BadPackage,
  type PluginPackage,
  readPackage,
  readPackages,
} from '@netro-runtime/core';

/** Those that NetroBot takes from the runtime. The first of a type is the one used at first. */
const fromRuntime = [
  'agents-standard',
  'framework-langgraph',
  'framework-strands',
  'gateways-builtin',
  'memory-builtin',
  'memory-simple',
  'models-bedrock',
  'models-claude',
  'models-gemini',
  'models-ollama',
  'models-openai',
  'safety-builtin',
];

/** Its own, such as sign-in and Telegram. */
const own = fileURLToPath(new URL('../../../plugins', import.meta.url));
/** The agents anyone can add, which the project keeps for all. */
export const community = fileURLToPath(new URL('../../../community/agents', import.meta.url));
const { resolve } = createRequire(import.meta.url);

/** The plugins that come with NetroBot. */
export async function originals(): Promise<(PluginPackage | BadPackage)[]> {
  const found = await Promise.all(
    fromRuntime.map((name) => {
      const manifest = resolve(`@netro-runtime/plugin-${name}/netro.plugin.json`);
      return readPackage(dirname(manifest), { bundled: true });
    }),
  );
  const place = (item: PluginPackage | BadPackage) =>
    'manifest' in item ? pluginTypes.indexOf(item.manifest.type) : pluginTypes.length;
  return [...found, ...(await readPackages(own, { bundled: true }))].sort(
    (a, b) => place(a) - place(b),
  );
}
