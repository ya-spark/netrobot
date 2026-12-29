import type { Agent, Skill } from './agents.js';
import type { Rule } from './automation.js';
import type { Id, Json, Page, Scope, Time } from './basics.js';
import type { EventName, PluginType } from './manifest.js';
import type { MemoryPlace } from './memory.js';
import type { Interfaces, PluginState } from './plugin.js';
import type { JobStatus, Step } from './framework.js';
import type { Action, Permission } from './safety.js';

/** What the core gives a plugin when it starts. */
export interface Core {
  readonly pluginId: string;
  settings(scope: Scope): Promise<Json>;
  /** One of this plugin's own secret settings. */
  secret(scope: Scope, name: string): Promise<string>;
  readonly store: Store;
  /** The plugin's own private folder. */
  readonly folder: string;
  /** Uploads and documents, kept by the core and passed on by id. */
  readonly files: Files;
  /** Chats and messages, kept by the core so that every framework sees the same ones. */
  readonly chats: Chats;
  /**
   * The active plugin of a type. Refused unless listed in `permissions.use`. AI requests
   * made this way are counted by the core, which stops them at the monthly cap.
   */
  use<T extends PluginType>(type: T, pluginId?: string, signInId?: Id): Promise<Interfaces[T]>;
  /** The memories of the agent that a scope is for. */
  memories(scope: Scope): Promise<MemoryPlace[]>;
  /**
   * For the framework: what the agent of this scope is told about the person, how it should talk
   * and the rules they gave it. Empty for any other plugin.
   */
  profile(scope: Scope): Promise<string>;
  readonly events: EventBus;
  /**
   * Asks the safety plugin, then runs the action or refuses it. The core already does this
   * when a plugin uses `Tools.call` or `Channel.send`. A plugin uses it for any other action
   * with an effect outside the product.
   *
   * The same `callId` never acts twice, and gives the same result again. If the product stopped in
   * the middle of it, it fails, because nobody can know whether it happened. Only an action that
   * reads or drafts is then done again.
   */
  act<T extends Json>(
    scope: Scope,
    callId: Id,
    action: Action,
    /** Gets the action's details, which the person may have changed before allowing it. */
    run: (details: Json) => Promise<T>,
  ): Promise<T>;
  /** Refused unless listed in `permissions.manage`. */
  readonly manage: Manage;
  /** Technical log. The activity history is written by the core alone. */
  log(level: 'info' | 'warn' | 'error', message: string, data?: Json): void;
}

/** Records the plugin owns. The core keeps plugins and workspaces apart. */
export interface Store {
  get(scope: Scope, collection: string, id: Id): Promise<Json | undefined>;
  put(scope: Scope, collection: string, id: Id, value: Json): Promise<void>;
  delete(scope: Scope, collection: string, id: Id): Promise<void>;
  /** In order of id, unless `sort` says otherwise. */
  find(scope: Scope, collection: string, query: Query): Promise<Page<{ id: Id; value: Json }>>;
}

export interface Query {
  /** Every one must match. A field is a top-level key of the value. */
  where?: { field: string; is: '=' | '<' | '>' | 'in'; value: Json }[];
  /** Full-text search over the collection. */
  text?: string;
  sort?: { field: string; descending?: boolean };
  /** 100 if not given. */
  limit?: number;
  after?: string;
}

export interface FileInfo {
  id: Id;
  name: string;
  type: string;
  bytes: number;
  madeBy: Id;
  at: Time;
}

export interface Files {
  save(
    scope: Scope,
    file: { name: string; type: string },
    content: AsyncIterable<Uint8Array>,
  ): Promise<FileInfo>;
  info(scope: Scope, id: Id): Promise<FileInfo | undefined>;
  read(scope: Scope, id: Id): AsyncIterable<Uint8Array>;
  delete(scope: Scope, id: Id): Promise<void>;
}

export interface Chat {
  id: Id;
  agentId: Id;
  title: string;
  updatedAt: Time;
}

export interface Message {
  id: Id;
  chatId: Id;
  from: 'user' | 'agent';
  text: string;
  files?: Id[];
  /** The job that wrote it, for a message from an agent. */
  jobId?: Id;
  at: Time;
}

export interface Chats {
  list(scope: Scope, agentId: Id, after?: string): Promise<Page<Chat>>;
  /** Oldest first. */
  messages(scope: Scope, chatId: Id, after?: string): Promise<Page<Message>>;
  /** Adding with a key that was used before changes nothing, and gives the first message back. */
  add(scope: Scope, message: Omit<Message, 'id' | 'at'>, key: string): Promise<Message>;
  search(scope: Scope, text: string, after?: string): Promise<Page<Message>>;
}

/** Things that have happened. An event never asks for anything. */
export interface Events extends Record<EventName, object> {
  'message.received': { channelId: Id; chatId: Id; messageId: Id };
  'job.started': { jobId: Id; agentId: Id };
  'job.step': { jobId: Id; step: Step };
  'job.finished': { jobId: Id; status: JobStatus };
  'approval.requested': { approvalId: Id };
  'approval.answered': { approvalId: Id; answer: 'allow' | 'deny' };
  /** The owner clicked, or the change ran out of time. */
  'change.answered': { confirmationId: Id; answer: 'confirmed' | 'refused' | 'expired' };
  'memory.saved': { memoryId: Id };
  'agent.changed': { agentId: Id };
  'permission.changed': { ruleId: Id };
  'automation.changed': { ruleId: Id };
  'skill.changed': { skillId: Id };
  'everything.paused': { paused: boolean };
  'plugin.changed': { pluginId: string; state: PluginState };
}

export interface EventBus {
  emit<K extends EventName>(scope: Scope, name: K, data: Events[K]): Promise<void>;
  on<K extends EventName>(
    name: K,
    handler: (scope: Scope, data: Events[K]) => Promise<void>,
  ): Promise<void>;
}

/** Changes to the product itself, such as those the main assistant asks for. */
export interface Manage {
  plugins(
    scope: Scope,
  ): Promise<{ id: string; type: PluginType; version: string; state: PluginState }[]>;
  activity(scope: Scope, filter: ActivityFilter): Promise<Page<Activity>>;
  /**
   * The core decides whether the change goes ahead, follows the safety rules, or waits for a
   * click by the owner. The caller cannot choose, and is told which.
   */
  change(
    scope: Scope,
    change: Change,
  ): Promise<{ status: 'done' } | { status: 'waiting'; confirmationId: Id }>;
  /** Gives a simple task to another agent, and brings back what it said. */
  pass(
    scope: Scope,
    agentId: Id,
    task: string,
  ): Promise<{ status: 'done' | 'waiting' | 'failed'; reply: string }>;
}

/** Without an id, something new is made. */
export type Draft<T extends { id: Id }> = Omit<T, 'id'> & { id?: Id };

/** Keys and passwords are typed on a screen, and never appear in a change. */
export type Change =
  | { type: 'plugin.add'; from: string }
  | { type: 'plugin.replace'; pluginId: string; from: string }
  | { type: 'plugin.delete'; pluginId: string }
  | { type: 'plugin.settings'; pluginId: string; settings: Json }
  | { type: 'agent.save'; agent: Draft<Agent> }
  | { type: 'agent.delete'; agentId: Id }
  | { type: 'schedule.save'; rule: Draft<Rule> }
  | { type: 'schedule.pause'; ruleId: Id }
  | { type: 'schedule.delete'; ruleId: Id }
  | { type: 'permission.save'; rule: Draft<Omit<Permission, 'madeBy' | 'madeAt'>> }
  | { type: 'permission.delete'; ruleId: Id }
  | { type: 'skill.save'; skill: Draft<Skill> }
  | { type: 'skill.delete'; skillId: Id }
  | { type: 'job.stop'; jobId: Id }
  /** Pause everything goes ahead at once. Resuming needs a click. */
  | { type: 'everything.pause' }
  | { type: 'everything.resume' };

/** One entry in the history. Written by the core, and never changed afterwards. */
export interface Activity {
  id: Id;
  at: Time;
  by: { type: 'agent' | 'user'; id: Id } | { type: 'plugin'; id: string };
  /** The plugin that carried it out, when that is not who did it. */
  pluginId?: string;
  chatId?: Id;
  jobId?: Id;
  action: string;
  /** In plain words, with passwords and keys removed. */
  summary: string;
  result: 'done' | 'failed' | 'refused';
  /** What allowed or refused it. `ruleText` is the wording at the time. */
  decidedBy: { ruleId: Id; ruleText: string } | { userId: Id } | 'default' | 'no answer';
}

export interface ActivityFilter {
  agentId?: Id;
  pluginId?: string;
  result?: Activity['result'];
  text?: string;
  since?: Time;
  until?: Time;
  after?: string;
}
