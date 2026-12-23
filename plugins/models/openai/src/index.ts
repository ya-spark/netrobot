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

/** US dollars for a million tokens, input and output, for short requests. Checked in December 2026. */
const prices: Record<string, [number, number]> = {
  'gpt-6.3-astra': [8, 40],
  'gpt-6.2-astra': [8, 40],
  'gpt-6-astra': [10, 50],
  'gpt-6.2-sol': [2, 10],
  'gpt-6.1-sol': [2, 10],
  'gpt-6-sol': [2, 10],
  'gpt-6.1-terra': [1, 5],
  'gpt-6-luna': [0.1, 0.5],
  'gpt-5.6-sol': [5, 30],
  'gpt-5.6-terra': [2, 12],
  'gpt-5.6-luna': [0.2, 1.2],
  'gpt-5.5': [5, 30],
  'gpt-5.5-pro': [30, 180],
  'gpt-5.4': [2.5, 15],
  'gpt-5.4-pro': [30, 180],
  'gpt-5.4-mini': [0.75, 4.5],
  'gpt-5.4-nano': [0.2, 1.25],
  'gpt-5.2': [1.75, 14],
  'gpt-5.2-pro': [21, 168],
  'gpt-5.1': [1.25, 10],
  'gpt-4.1': [2, 8],
  'gpt-4.1-mini': [0.4, 1.6],
  'gpt-4o': [2.5, 10],
  'gpt-4o-mini': [0.15, 0.6],
};

/** Nothing for a model that is not in the list, so that a price is never guessed. */
function priceOf(id: string) {
  const found = prices[id.replace(/-\d{4}-\d{2}-\d{2}$/, '')];
  return found && { price: { input: found[0], output: found[1] } };
}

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
              ...priceOf(id),
              ...(id === 'gpt-6.2-sol' && { suggested: true }),
            }));
        },
        async connect(scope, model) {
          const provider = createOpenAI({
            apiKey: await key(scope),
            baseURL: address,
            fetch: request,
          });
          // Nothing is kept on OpenAI's side. The chat is sent whole each time.
          return {
            model: provider(model),
            providerOptions: { openai: { store: false } },
            ...(/^(gpt-[5-9]|o\d)/.test(model) && {
              showThinking: { openai: { reasoningSummary: 'auto' } },
            }),
          };
        },
      });
    },
    async stop() {},
  });
}

export default openai();
