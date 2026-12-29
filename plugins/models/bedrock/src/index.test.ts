import { crc32 } from 'node:zlib';
import { fakeCore, pluginChecks } from '@netrobot/plugin-sdk/testing';
import type { Json, ModelMessage, ModelPart, ToolInfo } from '@netrobot/plugin-sdk';
import { describe, expect, test } from 'vitest';
import { bedrock } from './index.js';

const CLAUDE = 'us.anthropic.claude-sonnet-5-6';
const LLAMA = 'us.meta.llama3-3-70b-instruct-v1:0';
const SECRETS: Record<string, string> = { apiKey: 'key' };

const offered = (modelId: string, modelName: string, more: object = {}) => ({
  modelId,
  modelName,
  inferenceTypesSupported: ['INFERENCE_PROFILE'],
  responseStreamingSupported: true,
  modelLifecycle: { status: 'ACTIVE', startOfLifeTime: '2026-12-01T00:00:00Z' },
  ...more,
});
const route = (place: string, id: string, status = 'ACTIVE') => ({
  inferenceProfileId: `${place}.${id}`,
  status,
  models: [{ modelArn: `arn:aws:bedrock:us-east-1::foundation-model/${id}` }],
});

const modelSummaries = [
  offered('amazon.nova-pro-v1:0', 'Nova Pro'),
  offered('meta.llama3-3-70b-instruct-v1:0', 'Llama 3.3 70B Instruct', {
    modelLifecycle: { status: 'LEGACY', endOfLifeTime: '2027-03-30T00:00:00Z' },
  }),
  offered('meta.llama3-8b-instruct-v1:0', 'Llama 3 8B Instruct'),
  offered('anthropic.claude-3-haiku-20240307-v1:0', 'Claude 3 Haiku'),
  offered('anthropic.claude-sonnet-4-5-20250929-v1:0', 'Claude Sonnet 4.5', {
    inferenceTypesSupported: ['ON_DEMAND'],
    modelLifecycle: { status: 'ACTIVE', startOfLifeTime: '2025-09-29T00:00:00Z' },
  }),
  offered('anthropic.claude-sonnet-5-6', 'Claude Sonnet 5.6'),
  offered('anthropic.claude-opus-5-6', 'Claude Opus 5.6', {
    modelLifecycle: { status: 'ACTIVE', startOfLifeTime: '2026-11-01T00:00:00Z' },
  }),
  offered('anthropic.claude-mythos-9', 'Not reachable here'),
];
const inferenceProfileSummaries = [
  route('global', 'anthropic.claude-sonnet-5-6'),
  route('us', 'anthropic.claude-sonnet-5-6'),
  route('global', 'anthropic.claude-opus-5-6'),
  route('us', 'meta.llama3-3-70b-instruct-v1:0'),
  route('us', 'meta.llama3-8b-instruct-v1:0'),
  route('us', 'anthropic.claude-3-haiku-20240307-v1:0'),
];

/** Stands in for Amazon. It asks for a tool once, when the chat says "use look". */
function fake() {
  const sent: { url: string; headers: Headers; body: string }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    sent.push({ url, headers: new Headers(init?.headers), body });
    if (url.includes('/foundation-models')) return Response.json({ modelSummaries });
    if (url.includes('/inference-profiles')) return Response.json({ inferenceProfileSummaries });
    if (url.includes('no-such-model')) {
      return Response.json({ message: 'Could not resolve the model.' }, { status: 404 });
    }
    const use = body.includes('use look') && !body.includes('forty-two');
    const toolUse = { toolUseId: 'tool_1', name: 'look' };
    const usage = { inputTokens: 5, outputTokens: 2, totalTokens: 7 };
    const stopReason = use ? 'tool_use' : 'end_turn';
    if (url.endsWith('/converse')) {
      const content = use
        ? [{ toolUse: { ...toolUse, input: { n: 1 } } }]
        : [{ text: 'Hello there' }];
      return Response.json({
        output: { message: { role: 'assistant', content } },
        stopReason,
        usage,
      });
    }
    // As Amazon does.
    if (url.includes('llama') && body.includes('toolConfig')) {
      const message = "This model doesn't support tool use in streaming mode.";
      return Response.json({ message }, { status: 400 });
    }
    const delta = (contentBlockIndex: number, delta: Json): [string, Json] => [
      'contentBlockDelta',
      { contentBlockIndex, delta },
    ];
    return events([
      ['messageStart', { role: 'assistant' }],
      ...(use
        ? [
            delta(0, { reasoningContent: { text: 'Hm' } }),
            delta(0, { reasoningContent: { signature: 'signed-1' } }),
            ['contentBlockStop', { contentBlockIndex: 0 }] as [string, Json],
            ['contentBlockStart', { contentBlockIndex: 1, start: { toolUse } }] as [string, Json],
            delta(1, { toolUse: { input: '{"n":1}' } }),
            ['contentBlockStop', { contentBlockIndex: 1 }] as [string, Json],
          ]
        : [
            delta(0, { text: 'Hello ' }),
            delta(0, { text: 'there' }),
            ['contentBlockStop', { contentBlockIndex: 0 }] as [string, Json],
          ]),
      ['messageStop', { stopReason }],
      ['metadata', { usage, metrics: { latencyMs: 1 } }],
    ]);
  };
  return { request, sent };
}

/** Amazon's own binary format: lengths, headers, the JSON, and a checksum of each. */
function events(list: [type: string, data: Json][]) {
  const frame = ([type, data]: [string, Json]) => {
    const headers = Buffer.concat(
      Object.entries({ ':message-type': 'event', ':event-type': type }).map(([name, value]) =>
        Buffer.concat([
          Buffer.from([name.length]),
          Buffer.from(name),
          Buffer.from([7, 0, value.length]),
          Buffer.from(value),
        ]),
      ),
    );
    const body = Buffer.from(JSON.stringify(data));
    const start = Buffer.alloc(12);
    start.writeUInt32BE(headers.length + body.length + 16, 0);
    start.writeUInt32BE(headers.length, 4);
    start.writeUInt32BE(crc32(start.subarray(0, 8)), 8);
    const all = Buffer.concat([start, headers, body]);
    const end = Buffer.alloc(4);
    end.writeUInt32BE(crc32(all));
    return Buffer.concat([all, end]);
  };
  return new Response(Buffer.concat(list.map(frame)), {
    headers: { 'content-type': 'application/vnd.amazon.eventstream' },
  });
}

describe('every models plugin must', () => {
  for (const { name, run } of pluginChecks('models', {
    plugin: () => bedrock(fake().request),
    core: { secrets: SECRETS },
  })) {
    test(name, run);
  }
});

test('lists Claude and Llama, newest first, each by its closest route', async () => {
  const { models, scope } = await start(fake().request);
  expect(await models.list(scope)).toEqual([
    {
      id: CLAUDE,
      name: 'Claude Sonnet 5.6',
      local: false,
      tools: true,
      contextTokens: 1_000_000,
      price: { input: 2.2, output: 11 },
      suggested: true,
    },
    expect.objectContaining({
      id: 'global.anthropic.claude-opus-5-6',
      price: { input: 4, output: 20 },
    }),
    expect.objectContaining({
      id: 'anthropic.claude-sonnet-4-5-20250929-v1:0',
      contextTokens: 200_000,
      price: { input: 3.3, output: 16.5 },
    }),
    expect.objectContaining({
      id: LLAMA,
      name: 'Llama 3.3 70B Instruct (ends 2027-03-30)',
      contextTokens: 128_000,
      price: { input: 0.72, output: 0.72 },
    }),
  ]);
});

for (const model of [CLAUDE, LLAMA]) {
  test(`${model} answers, asks for a tool, and is told what it gave`, async () => {
    const server = fake();
    const { ask } = await start(server.request);
    const hello = await ask(model, [say]);
    expect(text(hello)).toBe('Hello there');
    expect(hello.at(-1)).toEqual({ type: 'end', reason: 'done', inputTokens: 5, outputTokens: 2 });
    expect(server.sent.at(-1)!.url).toMatch(/\/converse-stream$/);

    const first = await ask(model, [{ role: 'user', text: 'use look' }], [look]);
    const asked = first.find((part) => part.type === 'tool');
    expect(asked?.call).toMatchObject({ name: 'look', input: { n: 1 } });
    expect(first.at(-1)).toMatchObject({ type: 'end', reason: 'tool' });

    const call = asked!.call;
    const last = await ask(
      model,
      [
        { role: 'system', text: 'Be brief.' },
        { role: 'user', text: 'use look' },
        { role: 'assistant', text: '', toolCalls: [call] },
        { role: 'tool', text: 'forty-two', toolCallId: call.id },
      ],
      [look],
    );
    expect(text(last)).toBe('Hello there');
    const { body } = server.sent.at(-1)!;
    expect(body).toContain('forty-two');
    expect(body).toContain('Be brief.');
    // Claude wants its signed thinking back.
    expect(body.includes('signed-1')).toBe(model === CLAUDE);
  });
}

test('shows the thinking of Claude when asked, and never asks Llama for it', async () => {
  const server = fake();
  const { models, scope } = await start(server.request);
  const ask = (model: string) =>
    Array.fromAsync(models.run(scope, { model, messages: [say], tools: [], think: true }));
  await ask(CLAUDE);
  expect(server.sent.at(-1)!.body).toContain('"display":"summarized"');
  await ask(LLAMA);
  expect(server.sent.at(-1)!.body).not.toContain('thinking');
});

test('sends the key only to Amazon, in the region that was set', async () => {
  const server = fake();
  process.env['AWS_ENDPOINT_URL'] = 'https://elsewhere.example';
  process.env['AWS_BEARER_TOKEN_BEDROCK'] = 'other';
  try {
    const { models, scope, ask } = await start(server.request, SECRETS, { region: 'eu-west-1' });
    await models.list(scope);
    await ask(CLAUDE, [say]);
  } finally {
    delete process.env['AWS_ENDPOINT_URL'];
    delete process.env['AWS_BEARER_TOKEN_BEDROCK'];
  }
  expect(server.sent.map(({ url }) => new URL(url).host)).toEqual([
    'bedrock.eu-west-1.amazonaws.com',
    'bedrock.eu-west-1.amazonaws.com',
    'bedrock-runtime.eu-west-1.amazonaws.com',
  ]);
  for (const { headers } of server.sent) expect(headers.get('authorization')).toBe('Bearer key');
});

test('refuses a region that would send the key elsewhere', async () => {
  const server = fake();
  const { ask } = await start(server.request, SECRETS, { region: 'evil.example/us-east-1' });
  await expect(ask(CLAUDE, [say])).rejects.toMatchObject({ code: 'invalid' });
  expect(server.sent).toHaveLength(0);
});

test('says clearly when there is no key, or a wrong one', async () => {
  const none = await start(fake().request, {});
  await expect(none.ask(CLAUDE, [say])).rejects.toMatchObject({
    code: 'not_allowed',
    message: 'Add your Bedrock API key in settings.',
  });
  const { models, scope, ask } = await start(async () =>
    Response.json({ message: 'The security token is invalid.' }, { status: 403 }),
  );
  const wrong = {
    code: 'not_allowed',
    message: 'AWS Bedrock did not accept the API key. Check it in settings.',
  };
  await expect(ask(CLAUDE, [say])).rejects.toMatchObject(wrong);
  await expect(models.list(scope)).rejects.toMatchObject(wrong);
});

test.each([
  ['Model use case details have not been submitted for this account.', 404, /short form/],
  ['Access denied. This Model is marked by provider as Legacy.', 404, /ending this model/],
  ["You don't have access to the model with the specified model ID.", 403, /may not use/],
  ['This model requires data retention mode aws_review.', 400, /data retention/],
])('says what to do when AWS answers "%s"', async (message, status, said) => {
  const { ask } = await start(async () => Response.json({ message }, { status }));
  await expect(ask(CLAUDE, [say])).rejects.toMatchObject({
    code: 'not_allowed',
    message: expect.stringMatching(said),
  });
});

const say: ModelMessage = { role: 'user', text: 'Say hello' };
const look: ToolInfo = {
  name: 'look',
  description: 'Looks something up',
  input: { type: 'object', properties: { n: { type: 'number' } } },
  writes: false,
};

async function start(
  request: typeof fetch,
  secrets: Record<string, string> = SECRETS,
  settings: Json = {},
) {
  const core = fakeCore({ secrets, settings });
  const models = await bedrock(request).start(core);
  const scope = core.scope();
  const ask = (model: string, messages: ModelMessage[], tools: ToolInfo[] = []) =>
    Array.fromAsync(models.run(scope, { model, messages, tools }));
  return { models, scope, ask };
}

const text = (parts: ModelPart[]) =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
