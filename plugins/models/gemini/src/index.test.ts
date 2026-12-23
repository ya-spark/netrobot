import { fakeCore, pluginChecks } from '@netrobot/plugin-sdk/testing';
import type { ModelMessage, ModelPart, ToolInfo } from '@netrobot/plugin-sdk';
import { describe, expect, test } from 'vitest';
import { gemini } from './index.js';

const MODEL = 'gemini-3-flash';
const SECRETS: Record<string, string> = { apiKey: 'key' };

/** Stands in for the provider. It asks for a tool once, when the chat says "use look". */
function fake() {
  const sent: { url: string; headers: Headers; body: string }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    sent.push({ url, headers: new Headers(init?.headers), body });
    const use = body.includes('use look') && !body.includes('forty-two');
    if (url.includes('/models?')) {
      return Response.json({
        models: [
          {
            name: `models/${MODEL}`,
            displayName: 'Flash',
            inputTokenLimit: 1_000_000,
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/gemini-embedding-2',
            displayName: 'Embed',
            supportedGenerationMethods: ['embedContent'],
          },
        ],
      });
    }
    if (url.includes('no-such-model')) {
      return Response.json(
        { error: { code: 404, message: 'model', status: 'NOT_FOUND' } },
        { status: 404 },
      );
    }
    const part = use
      ? { functionCall: { name: 'look', args: { n: 1 } }, thoughtSignature: 'signed-1' }
      : { text: 'Hello there' };
    const answer = {
      candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
    };
    return new Response(`data: ${JSON.stringify(answer)}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  return { request, sent };
}

describe('every models plugin must', () => {
  for (const { name, run } of pluginChecks('models', {
    plugin: () => gemini(fake().request),
    core: { secrets: SECRETS },
  })) {
    test(name, run);
  }
});

test('answers, lists its models, and counts tokens', async () => {
  const { models, scope, ask } = await start(fake().request);
  expect((await models.list(scope))[0]).toMatchObject({
    id: MODEL,
    name: 'Flash',
    contextTokens: 1_000_000,
  });
  const parts = await ask([say]);
  expect(text(parts)).toBe('Hello there');
  expect(parts.at(-1)).toEqual({ type: 'end', reason: 'done', inputTokens: 5, outputTokens: 2 });
});

test('asks for a tool, and is told what it gave', async () => {
  const server = fake();
  const { ask } = await start(server.request);
  const first = await ask([{ role: 'user', text: 'use look' }], [look]);
  const asked = first.find((part) => part.type === 'tool');
  expect(asked?.call).toMatchObject({ name: 'look', input: { n: 1 } });
  expect(first.at(-1)).toMatchObject({ type: 'end', reason: 'tool' });

  const call = asked!.call;
  await ask(
    [
      { role: 'system', text: 'Be brief.' },
      { role: 'user', text: 'use look' },
      { role: 'assistant', text: '', toolCalls: [call] },
      { role: 'tool', text: 'forty-two', toolCallId: call.id },
    ],
    [look],
  );
  const sent = server.sent.at(-1)!.body;
  expect(sent).toContain('forty-two');
  expect(sent).toContain('Be brief.');
  expect(sent).toContain('Looks something up');
});

test('says clearly when the key is wrong', async () => {
  const { models, scope, ask } = await start(async () =>
    Response.json({ error: { message: 'no', type: 'authentication_error' } }, { status: 401 }),
  );
  const wrong = {
    code: 'not_allowed',
    message: 'Gemini did not accept the API key. Check it in settings.',
  };
  await expect(ask([say])).rejects.toMatchObject(wrong);
  await expect(models.list(scope)).rejects.toMatchObject(wrong);
});

test('says clearly when there is no key', async () => {
  const { ask } = await start(fake().request, {});
  await expect(ask([say])).rejects.toMatchObject({
    code: 'not_allowed',
    message: 'Add your Gemini API key in settings.',
  });
});

test('says clearly when it cannot be reached', async () => {
  const { models, scope, ask } = await start(async () => {
    throw new TypeError('fetch failed');
  });
  const gone = { code: 'unavailable', retry: true, message: /Could not reach Gemini/ };
  await expect(ask([say])).rejects.toMatchObject({
    ...gone,
    message: expect.stringMatching(gone.message),
  });
  await expect(models.list(scope)).rejects.toMatchObject({ code: 'unavailable' });
});

test('gives Gemini its own notes back with the result', async () => {
  const server = fake();
  const { ask } = await start(server.request);
  const [asked] = await ask([{ role: 'user', text: 'use look' }], [look]);
  if (asked?.type !== 'tool') throw new Error('no tool');
  expect(asked.call.extra).toEqual({
    providerOptions: { google: { thoughtSignature: 'signed-1' } },
  });
  await ask(
    [
      say,
      { role: 'assistant', text: '', toolCalls: [asked.call] },
      { role: 'tool', text: 'ok', toolCallId: asked.call.id },
    ],
    [look],
  );
  expect(server.sent.at(-1)!.body).toContain('signed-1');
});

test('says the key is wrong when Google answers 400', async () => {
  const { ask } = await start(async () =>
    Response.json(
      {
        error: {
          code: 400,
          message: 'API key not valid. Please pass a valid API key.',
          status: 'INVALID_ARGUMENT',
        },
      },
      { status: 400 },
    ),
  );
  await expect(ask([say])).rejects.toMatchObject({ code: 'not_allowed' });
});

const say: ModelMessage = { role: 'user', text: 'Say hello' };
const look: ToolInfo = {
  name: 'look',
  description: 'Looks something up',
  input: { type: 'object', properties: { n: { type: 'number' } } },
  writes: false,
};

async function start(request: typeof fetch, secrets: Record<string, string> = SECRETS) {
  const core = fakeCore({ secrets });
  const models = await gemini(request).start(core);
  const scope = core.scope();
  const ask = (messages: ModelMessage[], tools: ToolInfo[] = [], model = MODEL) =>
    Array.fromAsync(models.run(scope, { model, messages, tools }));
  return { core, models, scope, ask };
}

const text = (parts: ModelPart[]) =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
