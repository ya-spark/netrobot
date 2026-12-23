import { createAnthropic } from '@ai-sdk/anthropic';
import { definePlugin, type ModelInfo, PluginFailure, type Scope } from '@netrobot/plugin-sdk';
import { aiSdkModels, getJson } from '@netrobot/plugin-sdk/ai-sdk';

// Given in full, so that a variable on the computer cannot send the key somewhere else.
const address = 'https://api.anthropic.com/v1';

interface Listed {
  data: { id: string; display_name: string; max_input_tokens?: number }[];
}

export function claude(request: typeof fetch = (...args) => fetch(...args)) {
  return definePlugin('models', {
    async start(core) {
      const key = (scope: Scope) =>
        core.secret(scope, 'apiKey').catch(() => {
          throw new PluginFailure('not_allowed', 'Add your Claude API key in settings.');
        });
      return aiSdkModels(core, {
        name: 'Claude',
        async list(scope) {
          const { data } = await getJson<Listed>(request, `${address}/models?limit=1000`, {
            headers: { 'x-api-key': await key(scope), 'anthropic-version': '2023-06-01' },
          });
          return data.map((model): ModelInfo => ({
            id: model.id,
            name: model.display_name,
            local: false,
            tools: true,
            contextTokens: model.max_input_tokens ?? 200_000,
          }));
        },
        async connect(scope, model) {
          const provider = createAnthropic({
            apiKey: await key(scope),
            baseURL: address,
            fetch: request,
          });
          // The API wants a limit. Every current model allows this one.
          return { model: provider(model), maxTokens: 32_000 };
        },
      });
    },
    async stop() {},
  });
}

export default claude();
