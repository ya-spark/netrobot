import { createAnthropic } from '@ai-sdk/anthropic';
import { definePlugin, type ModelInfo, PluginFailure, type Scope } from '@netrobot/plugin-sdk';
import { aiSdkModels, getJson } from '@netrobot/plugin-sdk/ai-sdk';

// Given in full, so that a variable on the computer cannot send the key somewhere else.
const address = 'https://api.anthropic.com/v1';

/** US dollars for a million tokens, input and output. Checked in December 2026. */
const prices: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40],
  'claude-mythos-5-2': [8, 40],
  'claude-fable-5-1': [10, 50],
  'claude-mythos-5-1': [10, 50],
  'claude-fable-5': [10, 50],
  'claude-opus-5-6': [4, 20],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-opus-4-7': [5, 25],
  'claude-opus-4-6': [5, 25],
  'claude-sonnet-5-6': [2, 10],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-sonnet-4-6': [3, 15],
  // For requests of up to 100,000 tokens.
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
};

/** Nothing for a model that is not in the list, so that a price is never guessed. */
function priceOf(id: string) {
  const found = prices[id.replace(/-\d{8}$/, '')];
  return found && { price: { input: found[0], output: found[1] } };
}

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
            ...priceOf(model.id),
            ...(model.id === 'claude-sonnet-5-6' && { suggested: true }),
          }));
        },
        async connect(scope, model) {
          const provider = createAnthropic({
            apiKey: await key(scope),
            baseURL: address,
            fetch: request,
          });
          // The API wants a limit. Every current model allows this one.
          return {
            model: provider(model),
            maxTokens: 32_000,
            // These think anyway, and keep it to themselves unless asked. Older ones would only
            // begin to think, and cost more.
            ...(/^claude-[a-z]+-[5-9]/.test(model) && {
              showThinking: {
                anthropic: { thinking: { type: 'adaptive', display: 'summarized' } },
              },
            }),
          };
        },
      });
    },
    async stop() {},
  });
}

export default claude();
