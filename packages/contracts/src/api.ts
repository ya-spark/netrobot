/** What the server sends to the web app, where it is not one of the plugins' own types. */
import type { Agent } from './agents.js';
import type { Id, Json } from './basics.js';
import type { Message } from './core.js';
import type { PluginType } from './manifest.js';
import type { ModelInfo } from './models.js';
import type { PluginState } from './plugin.js';
import type { Job, JobStatus, Step } from './runtime.js';

export interface PluginForm {
  id: string;
  type: PluginType;
  name: string;
  description: string;
  state: PluginState;
  problem?: string;
  settings?: {
    /** JSON Schema. A field marked `writeOnly` is a key or password. */
    schema: Json;
    values: { [name: string]: Json };
    /** Which keys and passwords are set. */
    secrets: { [name: string]: boolean };
  };
}

export interface AppState {
  version: string;
  paused: boolean;
  agents: Agent[];
}

export interface ProviderModels {
  pluginId: string;
  name: string;
  models: ModelInfo[];
  /** Why there are none, such as a key that is not set. */
  problem?: string;
}

export interface ChatView {
  messages: Message[];
  /** Jobs of this chat that are not finished. */
  jobs: { job: Job; status: JobStatus }[];
}

/** One line of a job's live events. "ended" is always the last. */
export type JobEvent = Step | { type: 'ended'; status: JobStatus };

export interface SentMessage {
  jobId: Id;
  chatId: Id;
}
