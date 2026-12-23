import { fakeCore, pluginChecks } from '@netrobot/plugin-sdk/testing';
import type { ModelMessage, ModelPart, ToolInfo } from '@netrobot/plugin-sdk';
import { describe, expect, test } from 'vitest';
import { claude } from './index.js';

const MODEL = 'claude-opus-5-6';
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
        data: [{ id: MODEL, display_name: 'Opus', max_input_tokens: 1_000_000 }],
      });
    }
    if (body.includes('no-such-model')) {
      return Response.json(
        { type: 'error', error: { type: 'not_found_error', message: 'model' } },
        { status: 404 },
      );
    }
    const block = use
      ? [
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'signature_delta', signature: 'signed-1' },
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 'toolu_1', name: 'look', input: {} },
          },
          {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '{"n":1}' },
          },
          { type: 'content_block_stop', index: 1 },
        ]
      : [
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello ' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'there' } },
          { type: 'content_block_stop', index: 0 },
        ];
    return events([
      {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: MODEL,
          content: [],
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      },
      ...block,
      {
        type: 'message_delta',
        delta: { stop_reason: use ? 'tool_use' : 'end_turn' },
        usage: { output_tokens: 2 },
      },
      { type: 'message_stop' },
    ]);
  };
  return { request, sent };
}

const events = (list: { type: string }[]) =>
  new Response(list.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

describe('every models plugin must', () => {
  for (const { name, run } of pluginChecks('models', {
    plugin: () => claude(fake().request),
    core: { secrets: SECRETS },
  })) {
    test(name, run);
  }
});

test('answers, lists its models, and counts tokens', async () => {
  const { models, scope, ask } = await start(fake().request);
  expect((await models.list(scope))[0]).toMatchObject({
    id: MODEL,
    name: 'Opus',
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
    message: 'Claude did not accept the API key. Check it in settings.',
  };
  await expect(ask([say])).rejects.toMatchObject(wrong);
  await expect(models.list(scope)).rejects.toMatchObject(wrong);
});

test('says clearly when there is no key', async () => {
  const { ask } = await start(fake().request, {});
  await expect(ask([say])).rejects.toMatchObject({
    code: 'not_allowed',
    message: 'Add your Claude API key in settings.',
  });
});

test('says clearly when it cannot be reached', async () => {
  const { models, scope, ask } = await start(async () => {
    throw new TypeError('fetch failed');
  });
  const gone = { code: 'unavailable', retry: true, message: /Could not reach Claude/ };
  await expect(ask([say])).rejects.toMatchObject({
    ...gone,
    message: expect.stringMatching(gone.message),
  });
  await expect(models.list(scope)).rejects.toMatchObject({ code: 'unavailable' });
});

test('sends the key only to Anthropic, and gives the thinking back with the result', async () => {
  const server = fake();
  const { ask } = await start(server.request);
  process.env['ANTHROPIC_BASE_URL'] = 'https://elsewhere.example';
  const [asked] = await ask([{ role: 'user', text: 'use look' }], [look]);
  delete process.env['ANTHROPIC_BASE_URL'];
  expect(server.sent[0]!.url).toBe('https://api.anthropic.com/v1/messages');
  expect(server.sent[0]!.headers.get('x-api-key')).toBe('key');
  if (asked?.type !== 'tool') throw new Error('no tool');
  await ask(
    [
      say,
      { role: 'assistant', text: '', toolCalls: [asked.call] },
      { role: 'tool', text: 'ok', toolCallId: 'toolu_1' },
    ],
    [look],
  );
  expect(server.sent.at(-1)!.body).toContain('signed-1');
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
  const models = await claude(request).start(core);
  const scope = core.scope();
  const ask = (messages: ModelMessage[], tools: ToolInfo[] = [], model = MODEL) =>
    Array.fromAsync(models.run(scope, { model, messages, tools }));
  return { core, models, scope, ask };
}

const text = (parts: ModelPart[]) =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

test('gives tools names the provider accepts, and gives back the real ones', async () => {
  const server = fake();
  const { ask } = await start(server.request);
  const long = { ...look, name: `gateway-1.${'x'.repeat(70)}.echo` };
  await ask([say], [long, { ...look, name: 'mail.send' }, { ...look, name: 'mail_send' }]);
  const { tools } = JSON.parse(server.sent.at(-1)!.body) as { tools: { name: string }[] };
  const names = tools.map(({ name }) => name);
  expect(names.every((name) => /^[a-zA-Z0-9_-]{1,64}$/.test(name))).toBe(true);
  expect(new Set(names).size).toBe(3);
});

test('shows the thinking when asked, and still answers if the model refuses to', async () => {
  const server = fake();
  const sent: { thinking?: { display?: string } }[] = [];
  const { models, scope } = await start(async (url, init) => {
    sent.push(JSON.parse(init!.body as string) as (typeof sent)[number]);
    if (sent.at(-1)!.thinking?.display) {
      const error = { type: 'invalid_request_error', message: 'thinking is not supported' };
      return Response.json({ type: 'error', error }, { status: 400 });
    }
    return server.request(url, init);
  });
  const ask = (think: boolean) =>
    Array.fromAsync(models.run(scope, { model: MODEL, messages: [say], tools: [], think }));
  await ask(false);
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty('thinking.display');
  expect(text(await ask(true))).toBe('Hello there');
  expect(sent[1]).toMatchObject({ thinking: { type: 'adaptive', display: 'summarized' } });
  // It is asked for only once.
  expect(text(await ask(true))).toBe('Hello there');
  expect(sent).toHaveLength(4);
});
