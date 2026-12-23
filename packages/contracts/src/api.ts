/** What the server sends to the web app, where it is not one of the plugins' own types. */
import type { Agent } from './agents.js';
import type { Rule } from './automation.js';
import type { Id, Json } from './basics.js';
import type { Gateway } from './gateways.js';
import type { MemoryItem, MemoryPlace, MemorySuggestion } from './memory.js';
import type { FileInfo, Message } from './core.js';
import type { PluginType } from './manifest.js';
import type { ModelInfo, Price } from './models.js';
import type { PluginState } from './plugin.js';
import type { Action, Permission } from './safety.js';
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
  /** The main assistant was deleted, and can be made again. */
  mainMissing: boolean;
  /** True until the owner has chosen an AI model to start with. */
  setup: boolean;
  /** The first chat, in which the main assistant asks who the person is, is still to be had. */
  intro: boolean;
  /** The month's limit for AI costs, once 80% of it is spent. */
  nearCap?: { spent: number; cap: number };
}

/** This month's AI costs, in US dollars. They are estimates. */
export interface Costs {
  /** When the month began. */
  since: string;
  total: number;
  /** Adds up to the total. An agent id of "" is for requests that no agent made. */
  agents: { agentId: Id; cost: number }[];
  /** Models used this month that have no price, so their cost is not counted. */
  uncounted: { pluginId: string; model: string }[];
  cap: number | null;
  /** What one task may spend before it stops to ask. */
  jobCap: number | null;
  /** Prices the user entered, by "pluginId/model". */
  prices: { [key: string]: Price };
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
  /** How each answer came about, by the id of its job. */
  trails: { [jobId: Id]: Trail };
  /** Attached files, and those that agents wrote here, oldest first. */
  files: ChatFile[];
  /** Set while the main assistant is getting to know the person here. */
  intro?: IntroStep;
}

/** A question of the first chat. The question itself is the newest message. */
export interface IntroStep {
  /** Counted from 0. */
  step: number;
  of: number;
  choices: { label: string; answer: string }[];
  /** True if only one of the choices will do. */
  only: boolean;
}

/** What the person has said about themselves, and how their main assistant should be. */
export interface Profile {
  about: string;
  /** The main assistant's name. Empty if it was deleted. */
  name: string;
  personality: string;
  /** What the main assistant keeps to. Permissions are what hold it back. */
  rules: string;
  /** The time of the morning summary, such as "08:00", or null for none. */
  checkIn: string | null;
  /** Whether features are pointed out now and then. */
  tips: boolean;
}

/** Something the person has not used yet. */
export interface Tip {
  id: string;
  text: string;
  /** What the button says, and the screen it opens. */
  label: string;
  to: string;
}

/** One thing an agent did on the way to its answer. */
export type TrailStep =
  | { type: 'thinking'; text: string }
  /** Something it said before it went on. */
  | { type: 'text'; text: string }
  | {
      type: 'tool';
      id: Id;
      action: string;
      /** What it was used on, in short, such as the words searched for. */
      about?: string;
      state: 'doing' | 'done' | 'failed';
      problem?: string;
      /** The file it wrote. */
      fileId?: Id;
    };

export interface Trail {
  steps: TrailStep[];
  /** Milliseconds of work before the answer began, without the time it waited for a person. */
  ms: number;
}

/** A file in a chat. One with a version was written by an agent. */
export type ChatFile = FileInfo & { version?: number; jobId?: Id };

/**
 * One line of a job's live events. "trail" comes first, with what was done before, and the answer
 * so far. "ended" is always the last.
 */
export type JobEvent =
  | Step
  | { type: 'trail'; trail: Trail; text: string }
  | { type: 'file'; file: ChatFile }
  | { type: 'ended'; status: JobStatus };

export interface SentMessage {
  jobId: Id;
  chatId: Id;
}

export interface SignInState {
  signedIn: boolean;
  /** A new password must be chosen before anything else. */
  mustChange: boolean;
  /** What to say above the sign-in form. */
  hint?: string;
}

export interface Memories {
  places: MemoryPlace[];
  items: MemoryItem[];
  waiting: MemorySuggestion[];
  /** Whether useful things are saved without being asked. */
  learning: boolean;
}

/** A gateway on the Gateways screen. */
export type GatewayView = Gateway & {
  /** The one NetroBot comes with, which cannot be deleted. */
  isDefault: boolean;
};

/** An MCP server or a tool pack, and the tools it offers. */
export interface ToolServer {
  id: string;
  name: string;
  description: string;
  /** True for an MCP server the owner added. Any other is a tool pack, added as a plugin. */
  added: boolean;
  tools: { name: string; description: string; effect?: ToolEffect }[];
  problem?: string;
  /** For a server that needs an account. */
  signIn?: { kind: 'oauth' | 'key'; hasKey: boolean; connected: boolean; setupUrl?: string };
}

/**
 * What the owner says a tool of an added server does: only reads, makes small changes, sends or
 * runs things, or can delete for good or pay. Until they say, it counts as the last.
 */
export type ToolEffect = 'read' | 'change' | 'run' | 'erase';

/** A rule on the Permissions screen, with its plain words. */
export type RuleView = Permission & { text: string };

/** An action that waits for the person, and the rules they can keep, narrowest first. */
export interface Waiting {
  approvalId: Id;
  agentId?: Id;
  /** The chat it came up in. */
  chatId?: Id;
  action: Action;
  suggested: (Pick<Permission, 'agentId' | 'action' | 'only'> & { text: string })[];
}

/** A skill as read from a file or a link, before the person has added it. */
export interface SkillPreview {
  name: string;
  description: string;
  author?: string;
  text: string;
  files: { path: string; text?: string }[];
  warnings: string[];
  /** The text of SKILL.md and then of each file, with hidden characters made visible. */
  shown: string[];
  /** The skill of the same name that this would replace. */
  replaces?: { id: Id; shown: string };
}

/** One time a schedule ran, or did not. */
export interface Run {
  id: Id;
  at: string;
  state: 'started' | 'done' | 'retrying' | 'failed' | 'missed';
  note?: string;
}

/** A schedule, with when it runs next and what happened last. */
export interface Schedule {
  rule: Rule;
  next?: string;
  /** Where its work is written. */
  chatId?: Id;
  runs: Run[];
}

/** An agent as read from a file or a link, before the person has added it. */
export interface AgentPack {
  name: string;
  role: string;
  instructions: string;
  avatar?: string;
  author?: string;
  schedule?: { cron: string; task: string };
  /** The tool servers it asks for. It gets none of them unless the person gives them. */
  tools: { id: string; name: string; here: boolean }[];
  skills: {
    name: string;
    description: string;
    text: string;
    files: { path: string; text?: string }[];
  }[];
  warnings: string[];
  /** AGENT.md with hidden characters made visible. */
  shown: string;
}

/** A plugin as read from a file or a link, before the person has added it. */
export interface PluginPreview {
  /** Says which reading the person agreed to. */
  token: string;
  id: string;
  type: PluginType;
  name: string;
  description: string;
  author: string;
  version: string;
  /** Its permissions, as its package states them. */
  access: Json;
  replaces?: string;
  /** What could not move to it from the one in use. */
  left: string[];
  needsPassword: boolean;
}

/** Plugins that were switched off, and types with an earlier plugin to go back to. */
export interface PluginShelf {
  removed: { id: string; name: string; type: PluginType }[];
  back: { slot: PluginType; name: string }[];
  /** Installed and not in use, where only one can be on. */
  others: { id: string; name: string; type: PluginType }[];
}

/** What using another plugin in place of the present one would do. */
export interface PluginSwitch {
  name: string;
  replaces: string;
  /** What will not move over, and why. */
  left: string[];
  /** Jobs that are not finished. They are cancelled if the change is made now. */
  jobs: string[];
  needsPassword: boolean;
}

/** Someone who has written to NetroBot on a channel. */
export interface Sender {
  channelId: string;
  senderId: string;
  name: string;
  /** Waiting ones and blocked ones never reach an agent. Only the owner answers approvals. */
  state: 'waiting' | 'allowed' | 'blocked' | 'owner';
}

/** A change to NetroBot that waits for the owner's click. */
export interface PendingChange {
  id: string;
  /** Exactly what will happen. The click counts only for these words. */
  shown: string;
  /** The same words, in parts, so that a screen can lay them out. */
  title: string;
  parts: { label: string; text: string }[];
  at: string;
  /** The chat it was asked for in. */
  chatId?: Id;
}

/** Whether other devices on the home network can open the web app, and where. */
export interface Sharing {
  on: boolean;
  links: string[];
}

export interface BackupSettings {
  every: 'off' | 'day' | 'week';
  /** The folder they are saved in. */
  to: string;
  /** How many to keep. */
  keep: number;
}

export interface Backups extends BackupSettings {
  /** Newest first. */
  found: string[];
  last?: { at: string; problem?: string };
}

export interface UpdateState {
  check: boolean;
  channel: 'stable' | 'beta';
  version: string;
  /** Whether this copy was installed from a download, and can update itself. */
  canInstall: boolean;
  newer?: string;
  previous?: string;
  /** A version is in place, and starts when NetroBot is opened again. */
  restart?: boolean;
  /** Added plugins the newer version would not run. */
  breaks: string[];
  problem?: string;
}

/** Documents that chosen agents can use. */
export interface LibraryView {
  id: Id;
  name: string;
  /** The agents that can use it. */
  agentIds: Id[];
  /** Files added to the library itself. */
  files: { name: string; bytes: number; problem?: string }[];
  /** Folders on the computer that belong to it. */
  folders: {
    id: Id;
    /** What agents see in place of the path. */
    name: string;
    path: string;
    files: number;
    /** How many are still to be read. */
    left: number;
    /** There are more files than NetroBot reads. */
    more: boolean;
    problem?: string;
    /** Some of the files that could not be read, and why. */
    unread: { file: string; problem: string }[];
  }[];
}

/** The folders in one folder of this computer. */
export interface FolderList {
  path: string;
  up?: string;
  folders: { name: string; path: string }[];
  /** Good places to start from. */
  starts: { name: string; path: string }[];
}
