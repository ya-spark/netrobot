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
            }));
        },
        async connect(scope, model) {
          const provider = createGoogle({
            apiKey: await key(scope),
            baseURL: address,
            fetch: request,
          });
          return { model: provider(model) };
        },
      });
    },
    async stop() {},
  });
}

export default gemini();
