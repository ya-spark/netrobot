import type { Id, Json, Scope } from './basics.js';
import type { Draft } from './core.js';
import type { Base, Movable } from './plugin.js';
import type { Effect } from './safety.js';

export interface ToolInfo {
  name: string;
  description: string;
  /** JSON Schema. */
  input: Json;
  /** With none, or one the tool only claims, the core treats it as needing a person. */
  effect?: Effect;
  /** What it gives back was written by others, who may have hidden instructions in it. */
  untrusted?: boolean;
}

export interface ToolCall {
  /** Stays the same when the call is tried again. The core then gives back the first result. */
  id: Id;
  tool: string;
  input: Json;
}

/** A sign-in belongs to one gateway, so two can use the same tool with different accounts. */
export interface Gateway {
  id: Id;
  name: string;
  tools: { pluginId: string; signInId?: Id }[];
}

export interface Gateways extends Base, Movable<Gateway> {
  list(scope: Scope): Promise<Gateway[]>;
  save(scope: Scope, gateway: Draft<Gateway>): Promise<Gateway>;
  delete(scope: Scope, id: Id): Promise<void>;
  /** The tools behind this agent's gateways, without those it is never allowed to use. */
  toolsFor(scope: Scope): Promise<ToolInfo[]>;
  call(scope: Scope, call: ToolCall): Promise<Json>;
}

/**
 * Tool plugins are MCP servers. The core wraps each one in this interface, and runs one copy
 * for each sign-in, so a copy never sees another account.
 */
export interface Tools extends Base {
  list(): Promise<ToolInfo[]>;
  call(scope: Scope, call: ToolCall): Promise<Json>;
}
