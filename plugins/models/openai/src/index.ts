import { createOpenAI } from '@ai-sdk/openai';
import { definePlugin, type ModelInfo, PluginFailure, type Scope } from '@netrobot/plugin-sdk';
import { aiSdkModels, getJson } from '@netrobot/plugin-sdk/ai-sdk';

// Given in full, so that a variable on the computer cannot send the key somewhere else.
const address = 'https://api.openai.com/v1';

/** The list also holds models for speech, pictures and search, which cannot hold a chat. */
const chat = /^(gpt-|o\d)(?!.*(audio|realtime|image|tts|transcribe|search|instruct|codex))/;

/** OpenAI's list does not say how much a model can read. First match wins. */
const reads: [RegExp, number][] = [
  [/^gpt-6/, 1_050_000],
  [/^gpt-5/, 400_000],
  [/^gpt-4\.1/, 1_047_576],
  [/^o\d/, 200_000],
];

export function openai(request: typeof fetch = (...args) => fetch(...args)) {
  return definePlugin('models', {
    async start(core) {
      const key = (scope: Scope) =>
        core.secret(scope, 'apiKey').catch(() => {
          throw new PluginFailure('not_allowed', 'Add your OpenAI API key in settings.');
        });
      return aiSdkModels(core, {
        name: 'OpenAI',
        async list(scope) {
          const { data } = await getJson<{ data: { id: string }[] }>(request, `${address}/models`, {
            headers: { authorization: `Bearer ${await key(scope)}` },
          });
          return data
            .filter(({ id }) => chat.test(id))
            .sort((a, b) => (a.id < b.id ? 1 : -1))
            .map(({ id }): ModelInfo => ({
              id,
              name: id,
              local: false,
              tools: true,
              contextTokens: reads.find(([pattern]) => pattern.test(id))?.[1] ?? 128_000,
            }));
        },
        async connect(scope, model) {
          const provider = createOpenAI({
            apiKey: await key(scope),
            baseURL: address,
            fetch: request,
          });
          // Nothing is kept on OpenAI's side. The chat is sent whole each time.
          return { model: provider(model), providerOptions: { openai: { store: false } } };
        },
      });
    },
    async stop() {},
  });
}

export default openai();
