import type { Id, Json, Scope } from './basics.js';
import type { Base } from './plugin.js';

export type JobStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'done' | 'stopped' | 'failed';

/** Shown in chat and live activity. */
export type Step =
  | { type: 'text'; text: string }
  /** What the AI model shares of its thinking. It is shown, and never sent on. */
  | { type: 'thinking'; text: string }
  /** A tool is about to be used. The "tool" step with the same id says that it was. */
  | { type: 'using'; id: Id; action: string; input?: Json }
  | { type: 'tool'; id?: Id; action: string; reason: string; result?: Json }
  | { type: 'waiting'; approvalId: Id }
  | { type: 'question'; text: string }
  /** `retry` says that the same job may work later, such as when the internet was down. */
  | { type: 'error'; message: string; retry?: boolean };

export interface Job {
  /** Made by the core. The scope of every call about this job names it too. */
  id: Id;
  agentId: Id;
  chatId: Id;
  /** The message to answer. It is already in the chat. */
  messageId: Id;
  /**
   * Who asked. A job started by an agent keeps its own agent's permissions, and cannot
   * start another.
   */
  from: { type: 'person' | 'agent' | 'schedule' | 'channel' | 'app'; id: Id };
}

/**
 * Runs agents. The core keeps the chats, and the framework keeps only what it needs to carry on
 * with unfinished jobs, in its own store. That never moves to another framework.
 *
 * Each chat handles one message at a time, so a new job there is queued until the one before
 * it ends or waits for a person.
 *
 * Each tool call has an id that stays the same when it is tried again, so it never acts twice.
 */
export interface Framework extends Base {
  /**
   * Returns at once. Starting a job that was cut off, such as by a crash, carries on from where
   * it was, and so does starting one that failed, which is how it is tried again. Starting one
   * that is running, done or stopped changes nothing.
   */
  start(scope: Scope, job: Job): Promise<void>;
  /** Live steps from now on. Ends when the job ends or waits for a person. */
  watch(scope: Scope, jobId: Id): AsyncIterable<Step>;
  /** Called by the core once a person has answered. Other approvals can still be waiting. */
  continue(
    scope: Scope,
    jobId: Id,
    answers: { approvalId: Id; answer: 'allow' | 'deny' }[],
  ): Promise<void>;
  /** Takes in a message sent while the job is running. It is already in the chat. */
  redirect(scope: Scope, jobId: Id, messageId: Id): Promise<void>;
  /** Holds the job before its next action. */
  pause(scope: Scope, jobId: Id): Promise<void>;
  resume(scope: Scope, jobId: Id): Promise<void>;
  /** Returns once no further action can start. */
  stop(scope: Scope, jobId: Id): Promise<void>;
  status(scope: Scope, jobId: Id): Promise<JobStatus>;
  /** Listed before the framework is replaced or updated, so they can be finished or stopped. */
  unfinished(scope: Scope): Promise<{ job: Job; status: JobStatus }[]>;
}
