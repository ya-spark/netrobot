import { definePlugin, type ModelInfo, type Scope } from '@netrobot/plugin-sdk';
import { aiSdkModels, getJson } from '@netrobot/plugin-sdk/ai-sdk';
import { createOllama } from 'ollama-ai-provider-v2';

interface Shown {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
}

export function ollama(request: typeof fetch = (...args) => fetch(...args)) {
  return definePlugin('models', {
    async start(core) {
      async function settings(scope: Scope) {
        const set = ((await core.settings(scope)) ?? {}) as {
          address?: string;
          contextTokens?: number;
          think?: boolean;
        };
        return {
          address: (set.address || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
          // Ollama's own default is small, and it drops the start of a longer chat in silence.
          contextTokens: set.contextTokens ?? 32_768,
          think: set.think === true,
        };
      }
      const show = (address: string, model: string) =>
        getJson<Shown>(request, `${address}/api/show`, {
          method: 'POST',
          body: JSON.stringify({ model }),
        });
      /** How much this model can read here: its own limit, or the setting if that is less. */
      function reads({ model_info = {} }: Shown, wanted: number): number {
        const own = Object.entries(model_info).find(([key]) =>
          key.endsWith('.context_length'),
        )?.[1];
        return typeof own === 'number' ? Math.min(own, wanted) : wanted;
      }

      return aiSdkModels(core, {
        name: 'Ollama',
        // Its library fails on anything but pictures.
        reads: (type) => type.startsWith('image/'),
        async unreachable(scope) {
          const { address } = await settings(scope);
          return `Could not reach Ollama at ${address}. Check that it is running.`;
        },
        async list(scope) {
          const { address, contextTokens } = await settings(scope);
          const { models } = await getJson<{ models: { name: string }[] }>(
            request,
            `${address}/api/tags`,
          );
          const listed: ModelInfo[] = [];
          for (const { name } of models) {
            const shown = await show(address, name);
            // Models that only turn text into numbers cannot chat.
            if (shown.capabilities && !shown.capabilities.includes('completion')) continue;
            listed.push({
              id: name,
              name,
              local: true,
              ...(/^qwen3\.5:(4b|9b)$/.test(name) && { suggested: true }),
              tools: shown.capabilities?.includes('tools') ?? false,
              contextTokens: reads(shown, contextTokens),
            });
          }
          return listed;
        },
        async connect(scope, model) {
          const { address, contextTokens, think } = await settings(scope);
          const provider = createOllama({ baseURL: `${address}/api`, fetch: request });
          const shown = await show(address, model);
          const num_ctx = reads(shown, contextTokens);
          return {
            model: provider(model),
            providerOptions: { ollama: { options: { num_ctx } } },
            ...(think &&
              shown.capabilities?.includes('thinking') && {
                showThinking: { ollama: { think: true } },
              }),
          };
        },
      });
    },
    async stop() {},
  });
}

export default ollama();
