import type { Id, Time } from '@netro-runtime/contracts';
import type { Tables } from '@netro-runtime/core';
import type { WorkflowRun } from '@netrobot/api';

/** The runtime's tables, and those that only NetroBot has. */
export interface NetroBotTables extends Tables {
  sessions: {
    /** A hash of what the browser holds. */
    id: string;
    userId: Id;
    mustChange: number;
    expires: Time;
  };

  senders: {
    workspaceId: string;
    channelId: string;
    senderId: string;
    name: string;
    state: 'waiting' | 'allowed' | 'blocked' | 'owner';
    externalId: string;
    agentId: string | null;
    chatId: string | null;
  };

  /** Channels that others can read too, such as those of a team. */
  places: {
    workspaceId: string;
    channelId: string;
    placeId: string;
    name: string;
    state: 'waiting' | 'allowed' | 'blocked';
    agentId: string | null;
  };

  /** Chats that take place where others can read them. */
  sharedChats: {
    workspaceId: string;
    chatId: string;
    channelId: string;
    placeId: string;
    /** Where its answers go. Empty if nothing goes there by itself, or no longer. */
    externalId: string;
    agentId: string;
    at: string;
  };

  changes: {
    workspaceId: string;
    id: string;
    agentId: string;
    change: string;
    shown: string;
    at: string;
  };

  /** When each schedule runs next. Before each run had its own chat, they all wrote to this one. */
  schedules: {
    workspaceId: Id;
    ruleId: Id;
    spec: string;
    next: Time | null;
    chatId: Id | null;
  };

  /** Each time a schedule ran, or did not. */
  runs: {
    workspaceId: Id;
    id: Id;
    ruleId: Id;
    at: Time;
    jobId: Id | null;
    state: 'started' | 'done' | 'retrying' | 'failed' | 'missed';
    attempts: number;
    nextTry: Time | null;
    note: string | null;
  };

  /** When a run was over, and whether the person has looked at it. */
  runEnds: { workspaceId: Id; runId: Id; at: Time; seen: number };

  /** Chats of runs that the person has not carried on, which are not among the past chats. */
  runChats: { workspaceId: Id; chatId: Id; ruleId: Id };

  /** Chats with an answer that the person has not looked at. */
  unseenChats: { workspaceId: Id; chatId: Id };

  /** The channel that says when a run of a schedule did not work. */
  scheduleAlerts: { workspaceId: Id; ruleId: Id; channelId: string };

  /** Steps that run the same way every time. They are kept as JSON. */
  workflows: { workspaceId: Id; id: Id; name: string; steps: string };

  /** Each time a workflow ran, with its steps as they were then. */
  workflowRuns: {
    workspaceId: Id;
    id: Id;
    workflowId: Id;
    name: string;
    at: Time;
    from: WorkflowRun['from'];
    input: string | null;
    /** The plugin that the input came from. */
    pluginId: string | null;
    state: WorkflowRun['state'];
    steps: string;
  };

  /** Each event that came for a rule. What it said is kept only until it was handled. */
  happenings: {
    workspaceId: Id;
    ruleId: Id;
    key: string;
    at: Time;
    content: string | null;
    tries: number;
  };

  libraries: { workspaceId: Id; id: Id; name: string; at: Time };

  /** Folders on this computer that belong to a library. NetroBot never deletes one. */
  libraryFolders: { workspaceId: Id; id: Id; libraryId: Id; name: string; path: string };

  /** Which agents may use a library. With no row here, an agent cannot. */
  libraryAgents: { workspaceId: Id; libraryId: Id; agentId: Id };

  /** The one folder that an agent may use of a library. With no row here, it may use all of it. */
  libraryAgentFolders: { workspaceId: Id; libraryId: Id; agentId: Id; folder: string };

  /** Documents and slides that the person and their agents write. The content is kept as JSON. */
  artefacts: {
    workspaceId: Id;
    id: Id;
    kind: 'document' | 'slides' | 'sheet';
    name: string;
    folder: string;
    revision: number;
    at: Time;
    byName: string;
    preview: string;
    content: string;
    /** The file it came from. */
    originalId: Id | null;
    /** What was left out of that file, as a JSON list. */
    leftOut: string | null;
  };

  /** Those that others start from, and that are not in the list themselves. */
  artefactTemplates: { workspaceId: Id; artefactId: Id };

  /** How what the person makes looks. */
  brands: {
    workspaceId: Id;
    id: Id;
    name: string;
    at: Time;
    /** Its colours, letters and last line, as JSON. */
    look: string;
    /** 1 for the one that new artefacts get. */
    usual: number;
    /** Another one each time the logo changes. */
    logoId: Id | null;
    logoType: string | null;
    logo: Uint8Array | null;
  };

  /** How an artefact was before. What one writes in a few minutes is one version. */
  artefactVersions: {
    workspaceId: Id;
    artefactId: Id;
    version: number;
    name: string;
    began: Time;
    at: Time;
    /** Without one, the person wrote it. */
    agentId: Id | null;
    byName: string;
    content: string;
  };

  /** What an agent may do with artefacts. With no row, only the main assistant can use them. */
  artefactAgents: { workspaceId: Id; agentId: Id; access: 'none' | 'read' | 'write' };

  /** The pictures in artefacts, and the files they came from. */
  artefactFiles: {
    workspaceId: Id;
    id: Id;
    artefactId: Id;
    name: string;
    type: string;
    bytes: Uint8Array;
  };

  /** What is said about one place in an artefact. The place is kept as JSON. */
  artefactThreads: {
    workspaceId: Id;
    id: Id;
    artefactId: Id;
    at: Time;
    place: string;
    resolved: number;
  };
  artefactComments: {
    workspaceId: Id;
    id: Id;
    artefactId: Id;
    threadId: Id;
    at: Time;
    /** Who wrote it: a person or an agent. */
    userId: Id | null;
    agentId: Id | null;
    byName: string;
    /** 1 if only the owner sees it. */
    onlyMe: number;
    text: string;
    /** What an agent would change, as a JSON list, and what the person said to it. */
    edits: string | null;
    state: 'open' | 'accepted' | 'rejected' | null;
  };

  /** People the owner added, who see only what is shared with them. */
  users: {
    workspaceId: Id;
    id: Id;
    name: string;
    /** In small letters. */
    email: string;
    at: Time;
    /** What is saved of it, as JSON. Without one, they have not accepted the invitation. */
    password: string | null;
    /** The hash of what is in the link of their invitation, and until when it works. */
    invitation: string | null;
    invitationEnds: Time | null;
    lastSeen: Time | null;
  };

  /** Who may open an artefact. */
  artefactShares: {
    workspaceId: Id;
    artefactId: Id;
    userId: Id;
    access: 'view' | 'comment';
    ends: Time | null;
    /** 1 while the owner lets nobody in. It is the same for everyone with the same artefact. */
    paused: number;
    at: Time;
  };
}
