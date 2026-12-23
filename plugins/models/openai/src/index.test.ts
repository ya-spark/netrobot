import { fakeCore, pluginChecks } from '@netrobot/plugin-sdk/testing';
import type { ModelMessage, ModelPart, ToolInfo } from '@netrobot/plugin-sdk';
import { describe, expect, test } from 'vitest';
import { openai } from './index.js';

const MODEL = 'gpt-6.2-sol';
const SECRETS: Record<string, string> = { apiKey: 'key' };

/** Stands in for the provider. It asks for a tool once, when the chat says "use look". */
function fake() {
  const sent: { url: string; headers: Headers; body: string }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    sent.push({ url, headers: new Headers(init?.headers), body });
    const use = body.includes('use look') && !body.includes('forty-two');
    if (url.endsWith('/models')) {
      return Response.json({
        data: [{ id: MODEL }, { id: 'gpt-image-2' }, { id: 'text-embedding-4' }],
      });
    }
    if (body.includes('no-such-model')) {
      return Response.json(
        { error: { message: 'model', type: 'invalid_request_error' } },
        { status: 404 },
      );
    }
    const item = use
      ? {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'look',
          arguments: '{"n":1}',
          status: 'completed',
        }
      : { type: 'message', id: 'msg_1' };
    return events([
      { type: 'response.created', response: { id: 'resp_1', created_at: 0, model: MODEL } },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: use ? { ...item, arguments: '' } : item,
      },
      ...(use
        ? []
        : [
            { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'Hello ' },
            { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'there' },
          ]),
      { type: 'response.output_item.done', output_index: 0, item },
      {
        type: 'response.completed',
        response: { incomplete_details: null, usage: { input_tokens: 5, output_tokens: 2 } },
      },
    ]);
  };
  return { request, sent };
}

const events = (list: object[]) =>
  new Response(list.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

describe('every models plugin must', () => {
  for (const { name, run } of pluginChecks('models', {
    plugin: () => openai(fake().request),
    core: { secrets: SECRETS },
  })) {
    test(name, run);
  }
});

test('answers, lists its models, and counts tokens', async () => {
  const { models, scope, ask } = await start(fake().request);
  expect((await models.list(scope))[0]).toMatchObject({ id: MODEL, contextTokens: 1_050_000 });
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
    message: 'OpenAI did not accept the API key. Check it in settings.',
  };
  await expect(ask([say])).rejects.toMatchObject(wrong);
  await expect(models.list(scope)).rejects.toMatchObject(wrong);
});

test('says clearly when there is no key', async () => {
  const { ask } = await start(fake().request, {});
  await expect(ask([say])).rejects.toMatchObject({
    code: 'not_allowed',
    message: 'Add your OpenAI API key in settings.',
  });
});

test('says clearly when it cannot be reached', async () => {
  const { models, scope, ask } = await start(async () => {
    throw new TypeError('fetch failed');
  });
  const gone = { code: 'unavailable', retry: true, message: /Could not reach OpenAI/ };
  await expect(ask([say])).rejects.toMatchObject({
    ...gone,
    message: expect.stringMatching(gone.message),
  });
  await expect(models.list(scope)).rejects.toMatchObject({ code: 'unavailable' });
});

test('lists only models that can chat, and keeps nothing at OpenAI', async () => {
  const server = fake();
  const { models, scope, ask } = await start(server.request);
  expect((await models.list(scope)).map(({ id }) => id)).toEqual([MODEL]);
  await ask([say]);
  expect(JSON.parse(server.sent.at(-1)!.body)).toMatchObject({ store: false });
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
  const models = await openai(request).start(core);
  const scope = core.scope();
  const ask = (messages: ModelMessage[], tools: ToolInfo[] = [], model = MODEL) =>
    Array.fromAsync(models.run(scope, { model, messages, tools }));
  return { core, models, scope, ask };
}

const text = (parts: ModelPart[]) =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
