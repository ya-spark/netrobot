import type { Id, Json, Scope } from './basics.js';
import type { ToolInfo } from './gateways.js';
import type { Base } from './plugin.js';

/** In US dollars for a million tokens. */
export interface Price {
  input: number;
  output: number;
}

export interface ModelInfo {
  id: string;
  name: string;
  /** Runs on the user's own computer, so it costs nothing. */
  local: boolean;
  /** Can ask for tools. */
  tools: boolean;
  contextTokens: number;
  /** Missing if it is not known. */
  price?: Price;
  /** The one to start with, if the user has not chosen. */
  suggested?: boolean;
}

export interface ModelToolCall {
  id: string;
  name: string;
  input: Json;
  /** The provider's own notes on this call. Hand it back unchanged with the same call. */
  extra?: Json;
}

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  text: string;
  files?: Id[];
  /** What an assistant message asked for. */
  toolCalls?: ModelToolCall[];
  /** Which of those a tool message answers. */
  toolCallId?: string;
}

export type ModelPart =
  | { type: 'text'; text: string }
  /** What the provider shares of the model's thinking. Only if `think` was asked for. */
  | { type: 'thinking'; text: string }
  | { type: 'tool'; call: ModelToolCall }
  | {
      type: 'end';
      reason: 'done' | 'tool' | 'length' | 'refused';
      inputTokens: number;
      outputTokens: number;
    };

export interface Models extends Base {
  /** What this workspace can use, with its own keys and settings. */
  list(scope: Scope): Promise<ModelInfo[]>;
  /** Always finishes with an "end" part. A caller that stops reading ends the request. */
  run(
    scope: Scope,
    request: {
      model: string;
      messages: ModelMessage[];
      tools: ToolInfo[];
      maxTokens?: number;
      /** Also give what the provider shares of the thinking, for a person to read. */
      think?: boolean;
    },
  ): AsyncIterable<ModelPart>;
}
