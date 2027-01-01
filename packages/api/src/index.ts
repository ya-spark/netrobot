/** What NetroBot's server sends to its web app. */
import type {
  Activity,
  Agent,
  ChatFile,
  Gateway,
  Id,
  Job,
  JobStatus,
  Json,
  MemoryItem,
  MemoryPlace,
  MemorySuggestion,
  Message,
  ModelInfo,
  Rule,
  Trail,
} from '@netro-runtime/contracts';

import type { Sheet } from './sheets.js';
import type { Deck } from './slides.js';

export * from './brands.js';
export * from './calculator.js';
export * from './sheets.js';
export * from './slides.js';
export * from './comments.js';
export * from './diagrams.js';
export * from './users.js';

export interface AppState {
  version: string;
  paused: boolean;
  agents: Agent[];
  /** Which of them is Netro, the main assistant. */
  mainId?: Id;
  /** Those at work right now. */
  working: Id[];
  /** True until the owner has chosen an AI model to start with. */
  setup: boolean;
  /** The first chat, in which the main assistant asks who the person is, is still to be had. */
  intro: boolean;
  /** The month's limit for AI costs, once 80% of it is spent. */
  nearCap?: { spent: number; cap: number };
  /** How many chats with Netro Code wait for an answer. */
  codeAsks: number;
  /** What ended while the person was looking at something else. */
  unseen: Unseen;
}

export interface Unseen {
  /** Runs of schedules, and how many of them did not work. */
  runs: number;
  failed: number;
  /** Chats with a new answer. */
  chats: { agentId: Id; chatId: Id }[];
}

/** An entry in the history, and the chat it was done in if that is still there. */
export type ActivityEntry = Activity & {
  chat?: { agentId: Id; chatId: Id };
  /** Who did it, if it was one of the users and not the owner. */
  person?: string;
};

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
  /** The run of a schedule that this chat belongs to. */
  run?: ScheduledRun;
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

export interface SentMessage {
  jobId: Id;
  chatId: Id;
}

export interface Memories {
  /** Those that are sorted in topics come with the ones the person made. */
  places: (MemoryPlace & { topics?: string[] })[];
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

/** What a rule for an event waits for: "mail" for a new email, "web" for another program. */
export interface EventSettings {
  /** Whose Gmail is looked at, and whose AI model reads what came. */
  agentId: Id;
  /** It starts only if this fits, such as "a recruiter replied". */
  if?: string;
  /** Which emails, as a Gmail search. */
  query?: string;
  /** What the key of its address is checked against. */
  keyHash?: string;
}

/** One time a schedule ran, or did not. */
export interface Run {
  id: Id;
  at: string;
  state: 'started' | 'done' | 'retrying' | 'failed' | 'missed';
  note?: string;
  /** How long it took, in milliseconds. */
  ms?: number;
  /** True if it is over and the person has not looked at it. */
  unseen?: boolean;
  /** Its chat, if that is still there. */
  chat?: { agentId: Id; chatId: Id };
  /** The run of a workflow that it started, if that is still there. */
  workflowRunId?: Id;
}

/** With the schedule it belongs to. */
export type ScheduledRun = Run & { ruleId: Id; name: string };

/** A run on its own, with the steps of the workflow it started. */
export interface RunView {
  run: ScheduledRun;
  workflow?: WorkflowRun;
}

/** A schedule, with when it runs next and what happened last. */
export interface Schedule {
  rule: Rule;
  next?: string;
  last?: Run;
  /** How many of its runs the person has not looked at. */
  unseen: number;
  /** The channel that tells the person when a run did not work. */
  alert?: string;
}

/** One step of a workflow. The words of a step can hold "{{before}}", for what the step before gave. */
export type WorkflowStep = Drawn &
  /** An agent is given a task. */
  (
    | { type: 'agent'; agentId: Id; text: string }
    /** One tool is used, just as written here, with what this agent may do. */
    | { type: 'tool'; agentId: Id; tool: string; input: { [name: string]: Json } }
    /** It goes on only once the person says yes. */
    | { type: 'approval'; text: string }
    /** It goes one way or the other. A side that leads nowhere goes on with the next step. */
    | { type: 'if'; test: WorkflowTest; yes?: Id; no?: Id }
  );

/** Where a step is in the chart, and what comes after it. */
interface Drawn {
  id?: Id;
  /** The id of the step after it, or "end". Without it, the next one in the list. */
  next?: Id;
  at?: { x: number; y: number };
}

export type WorkflowTest =
  /** The AI model of an agent says whether it is so. It sees only what the step before gave. */
  | { by: 'agent'; agentId: Id; text: string }
  | { by: 'words'; text: string; is: 'has' | 'same' | 'more' | 'less' | 'empty'; value: string };

export interface Workflow {
  id: Id;
  name: string;
  steps: WorkflowStep[];
}

export interface WorkflowStepRun {
  step: WorkflowStep;
  /** It is "skipped" if the run ended without coming to it. */
  state: 'waiting' | 'doing' | 'asking' | 'done' | 'failed' | 'skipped';
  /** Which way an "if" went. */
  yes?: boolean;
  /** What it gave, for the steps after it. */
  output?: string;
  /** Why it did not work. */
  note?: string;
  /** The task it gave to an agent, and the chat of it. */
  jobId?: Id;
  chatId?: Id;
  approvalId?: Id;
  /** The plugin whose tool it used. */
  pluginId?: string;
}

/** One time a workflow ran. */
export interface WorkflowRun {
  id: Id;
  workflowId: Id;
  name: string;
  at: string;
  from: 'person' | 'schedule' | 'agent' | 'event';
  /** What it was started with. */
  input?: string;
  /** The plugin that this came from. */
  pluginId?: string;
  state: 'running' | 'done' | 'failed' | 'stopped';
  steps: WorkflowStepRun[];
}

/** A run in a list, without what its steps gave. */
export type WorkflowRunHead = Omit<WorkflowRun, 'steps' | 'input'>;

/** A workflow in the list of all. */
export interface WorkflowRow {
  id: Id;
  name: string;
  steps: number;
  /** Something in it is still to be filled in. */
  isDraft?: boolean;
  last?: WorkflowRunHead;
}

/** One workflow, with its newest runs. */
export interface WorkflowPage {
  workflow: Workflow;
  runs: WorkflowRunHead[];
}

/** A workflow, with what happened last. */
export interface WorkflowView {
  workflow: Workflow;
  runs: WorkflowRun[];
}

/** An agent as read from a file or a link, before the person has added it. */
export interface AgentPack {
  name: string;
  role: string;
  instructions: string;
  avatar?: string;
  author?: string;
  /** More about it, for the catalogue. */
  about?: string;
  schedule?: { cron: string; task: string };
  /** What the person fills in for it, such as a city. */
  settings: AgentSetting[];
  /** Its instructions, with the text of the skills that come with it. */
  prompt: string;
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

/** Something an agent needs to know from the person who adds it. */
export interface AgentSetting {
  id: string;
  label: string;
  type: 'text' | 'number' | 'choice';
  /** For a choice. */
  options?: string[];
  help?: string;
  value?: string;
}

/** An agent that comes with NetroBot for anyone to add. */
export interface CatalogueEntry {
  id: string;
  pack: AgentPack;
}

/** An agent as Netro wrote it from what the person said. */
export interface AgentIdea {
  name: string;
  role: string;
  avatar: string;
  instructions: string;
  tools: { id: string; name: string }[];
  schedule?: { cron: string; task: string };
}

/** All that is chosen for a new agent. */
export interface AgentDraft {
  name: string;
  role: string;
  avatar?: string;
  instructions: string;
  /** The AI platform, and one of its models or "auto". */
  model: { pluginId: string; model: string };
  gatewayIds: Id[];
  libraryIds: Id[];
  /** For a library of which it may use only one folder. */
  libraryFolders?: { [libraryId: Id]: string };
  /** What it may do with artefacts. Without it, nothing. */
  artefacts?: 'read' | 'write';
  memoryIds: Id[];
  /** Makes a memory with this name for it too. */
  newMemory?: string;
  settings?: { label: string; value: string }[];
  schedule?: { cron: string; task: string; timeZone: string };
}

/** Someone who has written to NetroBot on a channel. */
export interface Sender {
  channelId: string;
  senderId: string;
  name: string;
  /** Waiting ones and blocked ones never reach an agent. Only the owner answers approvals. */
  state: 'waiting' | 'allowed' | 'blocked' | 'owner';
}

/** A channel that others can read too, such as one of a team. */
export interface Place {
  channelId: string;
  placeId: string;
  name: string;
  /** An agent answers only in those that are allowed. */
  state: 'waiting' | 'allowed' | 'blocked';
  /** Who answers there. With none, the first agent. */
  agentId: string | null;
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
  /** The one that came with NetroBot. */
  isDefault?: boolean;
  /** The agents that can use it. */
  agentIds: Id[];
  /** The one folder in it that an agent may use, for those that may not use all of it. */
  agentFolders: { [agentId: Id]: string };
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

/** One folder of a library. A path starts at the library, with "/" between the parts. */
export interface LibraryFolder {
  /** The names of the folders in the library, and in each folder down to this one. */
  levels: { path: string; folders: string[] }[];
  /** Which folders of the library are folders on the computer. */
  linked: {
    id: Id;
    name: string;
    path: string;
    files: number;
    left: number;
    more: boolean;
    problem?: string;
  }[];
  files: LibraryFile[];
  /** How many files are of a kind that agents cannot read. */
  others: number;
  /** Whether files can be added and deleted here. */
  isOwn: boolean;
}

export interface LibraryFile {
  name: string;
  path: string;
  bytes: number;
  changed: string;
  /** Whether agents can find it now. If there is a problem, it was tried. */
  isRead: boolean;
  problem?: string;
}

/** A passage of a file with the words that were looked for. */
export interface LibraryHit {
  path: string;
  part: string;
}

/** The folders in one folder of this computer. */
export interface FolderList {
  path: string;
  up?: string;
  folders: { name: string; path: string }[];
  /** Good places to start from. */
  starts: { name: string; path: string }[];
}

/** What the server reports about itself. */
export interface ServerStatus {
  name: 'NetroBot';
  version: string;
}

/** A project folder that Netro Code knows. */
export interface CodeProject {
  name: string;
  root: string;
}

export interface CodeProjects {
  /** Whether Netro Code is there to be used. */
  installed: boolean;
  projects: CodeProject[];
}

export interface CodeChat {
  id: Id;
  title: string;
  updatedAt?: string;
}

/** A change to one file, with "+" and "-" in front of each line that differs. */
export interface CodeDiff {
  path: string;
  lines: string;
}

export type CodeItem =
  | { type: 'user' | 'agent'; text: string }
  | {
      type: 'step';
      id: string;
      title: string;
      state: 'doing' | 'done' | 'failed';
      text?: string;
      diffs?: CodeDiff[];
    };

/** What Netro Code asks before it goes on. */
export interface CodeQuestion {
  id: Id;
  title: string;
  text?: string;
  diffs: CodeDiff[];
  options: { id: string; name: string; yes: boolean }[];
}

/** A choice for a chat, such as its mode or its AI model. */
export interface CodeOption {
  id: string;
  name: string;
  value: string;
  choices: { value: string; name: string; about?: string }[];
}

/** News of a chat with Netro Code. */
export interface CodeNews {
  /** The first of the items that are new or different. Those before it stay as they were. */
  from: number;
  items: CodeItem[];
  working: boolean;
  question?: CodeQuestion;
  options: CodeOption[];
  problem?: string;
}

/** A part of a document, as the editor keeps it. */
export interface DocNode {
  type: string;
  attrs?: { [name: string]: Json };
  content?: DocNode[];
  text?: string;
  marks?: { type: string; attrs?: { [name: string]: Json } }[];
}

/** Something the person and their agents write together. */
export interface ArtefactRow {
  id: Id;
  kind: 'document' | 'slides' | 'sheet';
  name: string;
  /** The folder it is sorted into. An empty one is none. */
  folder: string;
  /** Goes up by one with every change, so that nobody saves over what they did not see. */
  revision: number;
  changedAt: string;
  changedBy: string;
  /** The start of it, for its card. */
  preview: string;
  /** Its first slide, if it has slides. */
  cover?: Deck;
  /** Others start from it, and it is not in the list itself. */
  isTemplate: boolean;
}

/** What an artefact is, whatever its kind. */
export type ArtefactContent = DocNode | Deck | Sheet;

export type Artefact = ArtefactRow & {
  /** A deck if its kind is "slides", a sheet if it is "sheet", and else a document. */
  content: ArtefactContent;
  /** Whether it came from a file, which is kept. */
  hasOriginal: boolean;
  /** What was left out when it was read from a file. */
  leftOut?: string[];
};

export interface ArtefactVersion {
  version: number;
  name: string;
  at: string;
  by: string;
  isAgent: boolean;
}

/** What Netro would change. Nothing is saved until the person accepts it. */
export interface ArtefactIdea {
  say: string;
  /** With the changes in it, if there are any. */
  content?: ArtefactContent;
  /** Which of its parts or slides are new, from the first one. */
  changed: number[];
  /** What it was made from. */
  revision: number;
}

/** What each agent may do with artefacts. Those that are not here cannot see them. */
export type ArtefactAccess = { [agentId: Id]: 'read' | 'write' };
