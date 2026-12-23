import { createGoogle } from '@ai-sdk/google';
import { definePlugin, type ModelInfo, PluginFailure, type Scope } from '@netrobot/plugin-sdk';
import { aiSdkModels, getJson } from '@netrobot/plugin-sdk/ai-sdk';

// Given in full, so that a variable on the computer cannot send the key somewhere else.
const address = 'https://generativelanguage.googleapis.com/v1beta';

interface Listed {
  models: {
    name: string;
    displayName: string;
    inputTokenLimit?: number;
    supportedGenerationMethods?: string[];
  }[];
}

/** US dollars for a million tokens, input and output, for short requests. Checked in December 2026. */
const prices: Record<string, [number, number]> = {
  'gemini-4-argon': [4, 20],
  'gemini-4-carbon': [4, 20],
  'gemini-4-hydrogen': [1.5, 7.5],
  'gemini-3.8-flash': [0.75, 3.75],
  'gemini-3.6-flash': [0.75, 3.75],
  'gemini-3.5-flash': [1.5, 9],
  'gemini-3.5-flash-lite': [0.3, 2.5],
  'gemini-3.1-pro-preview': [2, 12],
  'gemini-3.1-flash-lite': [0.25, 1.5],
  'gemini-3-flash-preview': [0.5, 3],
  'gemini-2.5-pro': [1.25, 10],
  'gemini-2.5-flash': [0.3, 2.5],
  'gemini-2.5-flash-lite': [0.1, 0.4],
};

/** Prices Google has said will change. */
const later: { from: string; prices: Record<string, [number, number]> } = {
  from: '2027-01-01',
  prices: { 'gemini-3.8-flash': [1.5, 7.5], 'gemini-3.6-flash': [1.5, 7.5] },
};

/** Nothing for a model that is not in the list, so that a price is never guessed. */
function priceOf(id: string) {
  const changed = new Date().toISOString() >= later.from ? later.prices[id] : undefined;
  const found = changed ?? prices[id];
  return found && { price: { input: found[0], output: found[1] } };
}

export function gemini(request: typeof fetch = (...args) => fetch(...args)) {
  return definePlugin('models', {
    async start(core) {
      const key = (scope: Scope) =>
        core.secret(scope, 'apiKey').catch(() => {
          throw new PluginFailure('not_allowed', 'Add your Gemini API key in settings.');
        });
      return aiSdkModels(core, {
        name: 'Gemini',
        keep: 'google',
        async list(scope) {
          const { models } = await getJson<Listed>(request, `${address}/models?pageSize=1000`, {
            headers: { 'x-goog-api-key': await key(scope) },
          });
          return models
            .filter(
              ({ name, supportedGenerationMethods }) =>
                supportedGenerationMethods?.includes('generateContent') &&
                /^models\/gemini-(?!.*(embedding|image|tts|audio|live))/.test(name),
            )
            .map((model): ModelInfo => ({
              id: model.name.slice('models/'.length),
              name: model.displayName,
              local: false,
              tools: true,
              contextTokens: model.inputTokenLimit ?? 128_000,
              ...priceOf(model.name.slice('models/'.length)),
              ...(model.name === 'models/gemini-3.8-flash' && { suggested: true }),
            }));
        },
        async connect(scope, model) {
          const provider = createGoogle({
            apiKey: await key(scope),
            baseURL: address,
            fetch: request,
          });
          return {
            model: provider(model),
            showThinking: { google: { thinkingConfig: { includeThoughts: true } } },
          };
        },
      });
    },
    async stop() {},
  });
}

export default gemini();
