import { fakeCore, pluginChecks } from '@netrobot/plugin-sdk/testing';
import type { ModelMessage, ModelPart, ToolInfo } from '@netrobot/plugin-sdk';
import { describe, expect, test } from 'vitest';
import { ollama } from './index.js';

const MODEL = 'llama4';
const SECRETS: Record<string, string> = {};

/** Stands in for the provider. It asks for a tool once, when the chat says "use look". */
function fake() {
  const sent: { url: string; headers: Headers; body: string }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    sent.push({ url, headers: new Headers(init?.headers), body });
    const use = body.includes('use look') && !body.includes('forty-two');
    if (url.endsWith('/api/tags')) {
      return Response.json({ models: [{ name: MODEL }, { name: 'embedder' }] });
    }
    if (url.endsWith('/api/show')) {
      if (body.includes('no-such-model')) {
        return Response.json({ error: 'model not found' }, { status: 404 });
      }
      return Response.json(
        body.includes('embedder')
          ? { capabilities: ['embedding'] }
          : {
              capabilities: ['completion', 'tools'],
              model_info: { 'llama.context_length': 131_072 },
            },
      );
    }
    const line = (message: object, done: boolean) =>
      JSON.stringify({
        model: MODEL,
        created_at: '2026-01-01T00:00:00Z',
        message: { role: 'assistant', content: '', ...message },
        done,
        ...(done && { done_reason: 'stop', prompt_eval_count: 5, eval_count: 2 }),
      });
    const lines = use
      ? [
          line({ tool_calls: [{ function: { name: 'look', arguments: { n: 1 } } }] }, false),
          line({}, true),
        ]
      : [line({ content: 'Hello ' }, false), line({ content: 'there' }, false), line({}, true)];
    return new Response(lines.join('\n') + '\n', {
      headers: { 'content-type': 'application/x-ndjson' },
    });
  };
  return { request, sent };
}

describe('every models plugin must', () => {
  for (const { name, run } of pluginChecks('models', {
    plugin: () => ollama(fake().request),
    core: { secrets: SECRETS },
  })) {
    test(name, run);
  }
});

test('answers, lists its models, and counts tokens', async () => {
  const { models, scope, ask } = await start(fake().request);
  expect((await models.list(scope))[0]).toMatchObject({
    id: MODEL,
    local: true,
    tools: true,
    contextTokens: 32_768,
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

test('asks Ollama for room for a long chat, and skips models that cannot chat', async () => {
  const server = fake();
  const { models, scope, ask } = await start(server.request);
  expect(await models.list(scope)).toHaveLength(1);
  await ask([say]);
  const chat = server.sent.at(-1)!;
  expect(chat.url).toBe('http://127.0.0.1:11434/api/chat');
  expect(JSON.parse(chat.body)).toMatchObject({ options: { num_ctx: 32_768 } });
});

test('says clearly when Ollama is not running', async () => {
  const { models, scope, ask } = await start(async () => {
    throw new TypeError('fetch failed');
  });
  const gone = {
    code: 'unavailable',
    retry: true,
    message: 'Could not reach Ollama at http://127.0.0.1:11434. Check that it is running.',
  };
  await expect(ask([say])).rejects.toMatchObject(gone);
  await expect(models.list(scope)).rejects.toMatchObject(gone);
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
  const models = await ollama(request).start(core);
  const scope = core.scope();
  const ask = (messages: ModelMessage[], tools: ToolInfo[] = [], model = MODEL) =>
    Array.fromAsync(models.run(scope, { model, messages, tools }));
  return { core, models, scope, ask };
}

const text = (parts: ModelPart[]) =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

test('says so when a file cannot be read', async () => {
  const { core, scope, ask } = await start(fake().request);
  const pdf = { name: 'bill.pdf', type: 'application/pdf' };
  async function* content() {
    yield new TextEncoder().encode('%PDF-1.4');
  }
  const { id } = await core.files.save(scope, pdf, content());
  await expect(ask([{ ...say, files: [id] }])).rejects.toMatchObject({
    code: 'invalid',
    message: 'Ollama cannot read this kind of file.',
  });
});
