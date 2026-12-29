/**
 * Turns a model from the Vercel AI SDK into the `Models` interface. A models plugin says how to
 * list its models and how to make one. Messages, tools, files and errors are handled here.
 * A plugin that imports this also needs the `ai` package.
 */
import {
  APICallError,
  type AssistantContent,
  jsonSchema,
  type LanguageModel,
  type ModelMessage as AiMessage,
  RetryError,
  UnsupportedFunctionalityError,
  streamText,
  tool,
  type ToolSet,
  type UserContent,
} from 'ai';
import {
  type Core,
  type ErrorCode,
  type Json,
  type ModelInfo,
  type ModelMessage,
  type ModelPart,
  type Models,
  type ModelToolCall,
  PluginFailure,
  type Scope,
  type ToolInfo,
} from '@netrobot/contracts';
import { healthy } from './index.js';

type ProviderOptions = NonNullable<Parameters<typeof streamText>[0]['providerOptions']>;

export interface Provider {
  /** As a user knows it. Used in error messages. */
  name: string;
  /** What this workspace can use, with its own key and settings. */
  list(scope: Scope): Promise<ModelInfo[]>;
  /** One model, ready to call, and anything this provider needs with each request. */
  connect(
    scope: Scope,
    model: string,
  ): Promise<{
    model: LanguageModel;
    maxTokens?: number;
    providerOptions?: ProviderOptions;
    /** What asks for the thinking to be shown, by the provider's name in the AI SDK. */
    showThinking?: ProviderOptions;
  }>;
  /**
   * The provider's name in the AI SDK, if its notes on a tool call must be sent back with it.
   */
  keep?: string;
  /** True for the kinds of file it can read, apart from text. All, if not given. */
  reads?(type: string): boolean;
  /** What to say when there is no answer at all. */
  unreachable?(scope: Scope): Promise<string>;
}

/** What `extra` on a tool call holds. */
interface Extra {
  /** The thinking that led to the calls, on the first one. Some providers want it back. */
  reasoning?: { text: string; providerOptions?: ProviderOptions }[];
  providerOptions?: ProviderOptions;
}

export function aiSdkModels(core: Core, provider: Provider): Models {
  async function problem(scope: Scope, error: unknown, model?: string): Promise<PluginFailure> {
    return providerFailure(error, {
      name: provider.name,
      ...(model !== undefined && { model }),
      ...(provider.unreachable && { unreachable: await provider.unreachable(scope) }),
    });
  }

  /** Models that refused to show their thinking, so that they are not asked again. */
  const keepsToItself = new Set<string>();

  const models: Models = {
    ...healthy,

    async list(scope) {
      try {
        return await provider.list(scope);
      } catch (error) {
        throw await problem(scope, error);
      }
    },

    async *run(scope, { model, messages, tools, maxTokens, think }): AsyncIterable<ModelPart> {
      const stop = new AbortController();
      let begun = false;
      let again = false;
      let show: ProviderOptions | undefined;
      try {
        const connected = await provider.connect(scope, model);
        const limit = maxTokens ?? connected.maxTokens;
        const names = safeNames([
          ...tools.map(({ name }) => name),
          ...messages.flatMap(({ toolCalls = [] }) => toolCalls.map(({ name }) => name)),
        ]);
        show = think && !keepsToItself.has(model) ? connected.showThinking : undefined;
        const options = both(connected.providerOptions, show);
        const result = streamText({
          model: connected.model,
          messages: await toAi(core, scope, messages, names.safe, provider),
          allowSystemInMessages: true,
          ...(tools.length > 0 && { tools: toTools(tools, names.safe) }),
          ...(limit !== undefined && { maxOutputTokens: limit }),
          ...(options && { providerOptions: options }),
          abortSignal: stop.signal,
          // Whoever asked decides whether to try again, as the error says if that may work.
          maxRetries: 0,
          onError: () => {},
        });

        const thinking = new Map<string, NonNullable<Extra['reasoning']>[number]>();
        let calls = 0;
        for await (const part of result.stream) {
          if (part.type === 'error') throw part.error;
          if (part.type === 'text-delta') {
            if (part.text !== '') yield { type: 'text', text: part.text };
            begun = true;
          } else if (
            part.type === 'reasoning-start' ||
            part.type === 'reasoning-delta' ||
            part.type === 'reasoning-end'
          ) {
            const block = thinking.get(part.id) ?? { text: '' };
            const more = part.type === 'reasoning-start' && [...thinking.values()].some(hasText);
            if (think && more) yield { type: 'thinking', text: '\n\n' };
            thinking.set(part.id, block);
            if (part.type === 'reasoning-delta') {
              block.text += part.text;
              if (think && part.text !== '') yield { type: 'thinking', text: part.text };
              begun = true;
            }
            if (part.providerMetadata) {
              block.providerOptions = { ...block.providerOptions, ...merged(block, part) };
            }
          } else if (part.type === 'tool-call') {
            begun = true;
            const extra: Extra = {};
            if (calls++ === 0 && thinking.size > 0) extra.reasoning = [...thinking.values()];
            const notes = provider.keep && part.providerMetadata?.[provider.keep];
            if (notes) extra.providerOptions = { [provider.keep!]: notes };
            const call: ModelToolCall = {
              id: part.toolCallId,
              name: names.real(part.toolName),
              input: (part.input ?? {}) as Json,
              ...(Object.keys(extra).length > 0 && { extra: plain(extra) }),
            };
            yield { type: 'tool', call };
          } else if (part.type === 'finish') {
            const { finishReason, totalUsage } = part;
            yield {
              type: 'end',
              reason:
                finishReason === 'content-filter'
                  ? 'refused'
                  : finishReason === 'length'
                    ? 'length'
                    : // Some providers say "stop" when they ask for a tool.
                      calls > 0
                      ? 'tool'
                      : 'done',
              inputTokens: totalUsage.inputTokens ?? 0,
              outputTokens: totalUsage.outputTokens ?? 0,
            };
          }
        }
      } catch (error) {
        // Not every model, or every account, may show its thinking. The answer matters more.
        if (show === undefined || begun || statusOf(error) !== 400) {
          throw await problem(scope, error, model);
        }
        keepsToItself.add(model);
        again = true;
      } finally {
        stop.abort();
      }
      if (again) {
        yield* models.run(scope, {
          model,
          messages,
          tools,
          ...(maxTokens !== undefined && { maxTokens }),
        });
      }
    },
  };
  return models;
}

const hasText = ({ text }: { text: string }) => text !== '';

function both(a?: ProviderOptions, b?: ProviderOptions): ProviderOptions | undefined {
  if (!a || !b) return a ?? b;
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return Object.fromEntries(names.map((name) => [name, { ...a[name], ...b[name] }]));
}

function statusOf(error: unknown): number | undefined {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(cause) ? cause.statusCode : undefined;
}

/** Adds what a later part says about a block of thinking to what an earlier one said. */
function merged(
  block: { providerOptions?: ProviderOptions },
  part: { providerMetadata?: ProviderOptions },
): ProviderOptions {
  return Object.fromEntries(
    Object.entries(part.providerMetadata ?? {}).map(([name, notes]) => [
      name,
      { ...block.providerOptions?.[name], ...notes },
    ]),
  );
}

const plain = (value: object) => JSON.parse(JSON.stringify(value)) as Json;

/**
 * Providers allow only letters, digits, "_" and "-" in a tool's name, and at most 64 of them,
 * so each name is changed on the way out and back on the way in.
 */
function safeNames(names: string[]) {
  const out = new Map<string, string>();
  const back = new Map<string, string>();
  for (const name of new Set(names)) {
    const plain = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-64);
    let safe = plain;
    for (let n = 2; back.has(safe); n++) safe = `${plain.slice(-60)}_${n}`;
    out.set(name, safe);
    back.set(safe, name);
  }
  return {
    safe: (name: string) => out.get(name) ?? name,
    real: (name: string) => back.get(name) ?? name,
  };
}

/** Tools are only described. The product runs them, after asking its safety plugin. */
function toTools(tools: ToolInfo[], safe: (name: string) => string): ToolSet {
  return Object.fromEntries(
    tools.map(({ name, description, input }) => [
      safe(name),
      tool({ description, inputSchema: jsonSchema(input as object) }),
    ]),
  );
}

async function toAi(
  core: Core,
  scope: Scope,
  messages: ModelMessage[],
  safe: (name: string) => string,
  provider: Provider,
): Promise<AiMessage[]> {
  const asked = new Map<string, string>();
  const out: AiMessage[] = [];
  for (const { role, text, files = [], toolCalls = [], toolCallId } of messages) {
    if (role === 'system') {
      out.push({ role, content: text });
    } else if (role === 'tool') {
      out.push({
        role,
        content: [
          {
            type: 'tool-result',
            toolCallId: toolCallId ?? '',
            toolName: safe(asked.get(toolCallId ?? '') ?? 'tool'),
            output: { type: 'text', value: text },
          },
        ],
      });
    } else if (role === 'assistant') {
      const content: Exclude<AssistantContent, string> = [];
      for (const { extra } of toolCalls) {
        for (const block of (extra as Extra | undefined)?.reasoning ?? []) {
          content.push({ type: 'reasoning', ...block });
        }
      }
      if (text !== '') content.push({ type: 'text', text });
      for (const { id, name, input, extra } of toolCalls) {
        asked.set(id, name);
        const { providerOptions } = (extra ?? {}) as Extra;
        content.push({
          type: 'tool-call',
          toolCallId: id,
          toolName: safe(name),
          input,
          ...(providerOptions && { providerOptions }),
        });
      }
      out.push({ role, content });
    } else if (files.length === 0) {
      out.push({ role, content: text });
    } else {
      const content: Exclude<UserContent, string> = [{ type: 'text', text }];
      for (const id of files) content.push(await filePart(core, scope, id, provider));
      out.push({ role, content });
    }
  }
  return out;
}

async function filePart(core: Core, scope: Scope, id: string, { name, reads }: Provider) {
  const info = await core.files.info(scope, id);
  if (!info) throw new PluginFailure('not_found', 'An attached file no longer exists.');
  const plainText = /^text\/|^application\/(json|xml)\b/.test(info.type);
  if (!plainText && reads && !reads(info.type)) {
    throw new PluginFailure('invalid', `${name} cannot read this kind of file.`);
  }
  const chunks = await Array.fromAsync(core.files.read(scope, id));
  const data = Buffer.concat(chunks);
  // Plain text goes in as text, which every provider can read.
  return plainText
    ? { type: 'text' as const, text: `File "${info.name}":\n${data.toString('utf8')}` }
    : { type: 'file' as const, data, mediaType: info.type, filename: info.name };
}

/** A request this plugin made itself, such as for the list of models, that was refused. */
export class HttpFailure extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HTTP ${status}`);
  }
}

/** Gets JSON from a provider, for the calls the AI SDK does not have. */
export async function getJson<T>(
  request: typeof fetch,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await request(url, { signal: AbortSignal.timeout(20_000), ...init });
  if (!response.ok) throw new HttpFailure(response.status, await response.text());
  return (await response.json()) as T;
}

/** Says what went wrong in words a user can act on. */
export function providerFailure(
  error: unknown,
  { name, model, unreachable }: { name: string; model?: string; unreachable?: string },
): PluginFailure {
  if (error instanceof PluginFailure) return error;
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (UnsupportedFunctionalityError.isInstance(cause)) {
    return new PluginFailure('invalid', `${name} cannot read this kind of file.`, { cause: error });
  }
  const call = APICallError.isInstance(cause) ? cause : undefined;
  const status = call?.statusCode ?? (cause instanceof HttpFailure ? cause.status : undefined);
  const body = call?.responseBody ?? (cause instanceof HttpFailure ? cause.body : '');
  // An error in the middle of an answer comes as an object with no status.
  const said = `${body} ${cause instanceof Error ? cause.message : JSON.stringify(cause)}`;
  const fail = (code: ErrorCode, message: string, retry?: boolean) =>
    new PluginFailure(code, message, { cause: error, ...(retry !== undefined && { retry }) });

  if (/credit balance|insufficient_quota|billing/i.test(said)) {
    return fail('not_allowed', `Your ${name} account has no credit left.`);
  }
  if (status === 401 || status === 403 || /api.?key.{0,20}(not valid|invalid)/i.test(said)) {
    return fail('not_allowed', `${name} did not accept the API key. Check it in settings.`);
  }
  if (status === 404) {
    return fail(
      'not_found',
      model ? `${name} has no model called "${model}".` : `${name} was not found at that address.`,
    );
  }
  if (status === 429) {
    return fail('unavailable', `${name} is limiting requests. Try again in a minute.`);
  }
  if (status !== undefined && status >= 500) {
    return fail('unavailable', `${name} is having a problem. Try again in a minute.`);
  }
  if (status !== undefined) return fail('invalid', `${name} could not handle this request.`);
  if (/overloaded|rate.?limit/i.test(said)) {
    return fail('unavailable', `${name} is busy. Try again in a minute.`);
  }
  // Only a fault on the way there means it could not be reached.
  const lost =
    call !== undefined ||
    /fetch failed|terminated|ECONN|ENOTFOUND|timed? ?out|aborted|network|socket/i.test(said);
  if (!lost) return fail('failed', `${name} could not handle this request.`);
  return fail('unavailable', unreachable ?? `Could not reach ${name}. Check your connection.`);
}
