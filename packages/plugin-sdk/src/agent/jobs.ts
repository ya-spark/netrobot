import {
  type Id,
  type Job,
  type JobStatus,
  type ModelMessage,
  PluginFailure,
  type Framework,
  type Scope,
  type Step,
  toFailure,
} from '@netrobot/contracts';
import { type Core, definePlugin, healthy } from '../index.js';
import { Slots } from './slots.js';
import type { Run, Wait } from './tools.js';

/** Answers to what a job waited for, by the engine's own keys. True: carry on past the limit. */
export type Answers = Record<string, 'allow' | 'deny'> | true;

/** How far a job got: what it waits for, or what it has to say at the end. */
export interface Outcome {
  waits: { key: string; wait: Wait }[];
  text: string;
}

/**
 * The part of a framework that a framework does: ask the model and run its tools until the job is
 * done or has to wait, and keep enough on the way to carry on after a restart.
 */
export interface Engine {
  advance(run: Run, thread: string, answers?: Answers): Promise<Outcome>;
  /**
   * Moves what was done to a new thread, followed by the new message. False if nothing had been
   * done yet, so that there is nothing to move.
   */
  redirect(run: Run, thread: string, next: string, message: ModelMessage): Promise<boolean>;
  /** Whether it stopped to ask about the number of steps. */
  atLimit(run: Run, thread: string): Promise<boolean>;
}

interface Saved {
  id: Id;
  job: Job;
  status: JobStatus;
  /** A new one each time the job is redirected. */
  thread: number;
  /** The engine's own key for each approval that is waited for. */
  waiting: { [approvalId: Id]: string };
  /** Why it failed, for whoever looks after it happened. */
  problem?: string;
  retry?: boolean;
}

interface Active {
  stop: AbortController;
  begun: boolean;
  finished: Promise<void>;
}

const ended: JobStatus[] = ['done', 'stopped', 'failed'];

function framework(core: Core, engine: Engine): Framework & { close(): Promise<void> } {
  const active = new Map<Id, Active>();
  const watchers = new Map<Id, Set<(step?: Step) => void>>();
  const chats = new Map<Id, Promise<void>>();
  const slots = new Slots();
  /** So that two answers to one job are taken one after the other. */
  const answering = new Map<Id, Promise<void>>();

  const tell = (jobId: Id, step?: Step) => watchers.get(jobId)?.forEach((watch) => watch(step));

  const save = (scope: Scope, saved: Saved) =>
    core.store.put(scope, 'jobs', saved.id, saved as never);

  async function load(scope: Scope, jobId: Id): Promise<Saved> {
    const saved = (await core.store.get(scope, 'jobs', jobId)) as Saved | undefined;
    if (!saved) throw new PluginFailure('not_found', 'That job does not exist.');
    return saved;
  }

  /** Saves where the job is, and ends the watching if nothing more will happen by itself. */
  async function setStatus(scope: Scope, saved: Saved, status: JobStatus) {
    saved.status = status;
    await save(scope, saved);
    if (status === 'running' || status === 'queued') return;
    if (ended.includes(status)) {
      await core.events.emit(scope, 'job.finished', { jobId: saved.id, status });
    }
    tell(saved.id);
  }

  async function settings(scope: Scope) {
    const set = ((await core.settings(scope)) ?? {}) as { jobsAtOnce?: number; maxSteps?: number };
    return { jobsAtOnce: set.jobsAtOnce ?? 3, maxSteps: set.maxSteps ?? 25 };
  }

  const thread = (saved: Saved) => `${saved.id}:${saved.thread}`;

  /** For looking at a job or changing what it knows, without working on it. */
  async function idle(scope: Scope, { job }: Saved): Promise<Run> {
    const { maxSteps } = await settings(scope);
    const { signal } = new AbortController();
    return { core, scope, job, maxSteps, stop: signal, tell: () => {} };
  }

  /** Works on a job in the background, after earlier ones in the same chat. */
  function work(scope: Scope, saved: Saved, answers?: Answers) {
    const { id, job } = saved;
    const stop = new AbortController();
    const before = chats.get(job.chatId) ?? Promise.resolve();
    const entry: Active = { stop, begun: false, finished: Promise.resolve() };
    active.set(id, entry);
    entry.finished = before.then(async () => {
      let free: (() => void) | undefined;
      try {
        const { jobsAtOnce, maxSteps } = await settings(scope);
        free = await slots.take(jobsAtOnce, job.from.type !== 'schedule', stop.signal);
        entry.begun = true;
        await advance(scope, saved, maxSteps, stop.signal, answers);
      } catch (error) {
        if (!stop.signal.aborted) {
          const failure = toFailure(error);
          saved.problem = failure.message;
          saved.retry = failure.retry;
          tell(id, { type: 'error', message: saved.problem, retry: failure.retry });
          await setStatus(scope, saved, 'failed');
        }
      } finally {
        free?.();
        if (active.get(id) === entry) active.delete(id);
      }
    });
    chats.set(job.chatId, entry.finished);
  }

  /** Runs the job until it is done or has to wait. */
  async function advance(
    scope: Scope,
    saved: Saved,
    maxSteps: number,
    stop: AbortSignal,
    answers?: Answers,
  ) {
    await setStatus(scope, saved, 'running');
    const { job } = saved;
    const run: Run = {
      core,
      scope,
      job,
      maxSteps,
      stop,
      tell: (step) => tell(saved.id, step),
    };
    const outcome = await engine.advance(run, thread(saved), answers);
    stop.throwIfAborted();

    saved.waiting = {};
    let tooLong: number | undefined;
    for (const { key, wait } of outcome.waits) {
      if ('steps' in wait) tooLong = wait.steps;
      else {
        saved.waiting[wait.approvalId] = key;
        tell(saved.id, { type: 'waiting', approvalId: wait.approvalId });
      }
    }
    if (tooLong !== undefined) {
      const text = `I have taken ${tooLong} steps on this. Should I carry on?`;
      await reply(scope, saved, text, `limit:${saved.id}:${tooLong}`);
      tell(saved.id, { type: 'question', text });
      return setStatus(scope, saved, 'paused');
    }
    if (Object.keys(saved.waiting).length > 0) return setStatus(scope, saved, 'waiting');
    await reply(scope, saved, outcome.text, `reply:${saved.id}`);
    return setStatus(scope, saved, 'done');
  }

  async function reply(scope: Scope, { id, job }: Saved, text: string, key: string) {
    await core.chats.add(scope, { chatId: job.chatId, from: 'agent', text, jobId: id }, key);
  }

  /** Stops work at once. An action that has begun is allowed to end. */
  async function halt(jobId: Id) {
    const running = active.get(jobId);
    if (!running) return;
    active.delete(jobId);
    running.stop.abort(new PluginFailure('failed', 'Stopped.'));
    // A queued job has nothing to finish, and must not wait for the one before it.
    if (running.begun) await running.finished;
  }

  return {
    ...healthy,
    async start(scope, job) {
      if (active.has(job.id)) return;
      const found = (await core.store.get(scope, 'jobs', job.id)) as Saved | undefined;
      const saved = found ?? { id: job.id, job, status: 'queued', thread: 0, waiting: {} };
      // A job that failed is tried again from where it got to.
      if (!['queued', 'running', 'failed'].includes(saved.status)) return;
      saved.status = 'queued';
      delete saved.problem;
      delete saved.retry;
      await save(scope, saved);
      await core.events.emit(scope, 'job.started', { jobId: job.id, agentId: job.agentId });
      work(scope, saved);
    },
    async *watch(scope, jobId) {
      const steps: (Step | undefined)[] = [];
      let wake = () => {};
      const watch = (step?: Step) => {
        steps.push(step);
        wake();
      };
      const all = watchers.get(jobId) ?? new Set();
      watchers.set(jobId, all.add(watch));
      try {
        const { status, problem, retry = false } = await load(scope, jobId);
        if (status !== 'running' && status !== 'queued' && !active.has(jobId)) {
          if (status === 'failed' && problem) yield { type: 'error', message: problem, retry };
          return;
        }
        while (true) {
          while (steps.length > 0) {
            const step = steps.shift();
            if (!step) return;
            yield step;
          }
          await new Promise<void>((resolve) => (wake = resolve));
        }
      } finally {
        all.delete(watch);
        if (all.size === 0) watchers.delete(jobId);
      }
    },
    async continue(scope, jobId, answers) {
      const take = async () => {
        await active.get(jobId)?.finished;
        const saved = await load(scope, jobId);
        if (saved.status !== 'waiting') return;
        const resume: Record<string, 'allow' | 'deny'> = {};
        for (const { approvalId, answer } of answers) {
          const key = saved.waiting[approvalId];
          if (key !== undefined) resume[key] = answer;
        }
        if (Object.keys(resume).length > 0) work(scope, saved, resume);
      };
      const mine = (answering.get(jobId) ?? Promise.resolve()).catch(() => {}).then(take);
      answering.set(jobId, mine);
      try {
        await mine;
      } finally {
        if (answering.get(jobId) === mine) answering.delete(jobId);
      }
    },
    async redirect(scope, jobId, messageId) {
      await halt(jobId);
      const saved = await load(scope, jobId);
      if (ended.includes(saved.status)) return;
      saved.job.messageId = messageId;

      // Carry what was done into a new thread, and say that the rest was not.
      const added = await core.chats.messages(scope, saved.job.chatId);
      let last = added.items.find(({ id }) => id === messageId);
      for (let after = added.next; !last && after !== undefined;) {
        const page = await core.chats.messages(scope, saved.job.chatId, after);
        last = page.items.find(({ id }) => id === messageId);
        after = page.next;
      }
      if (!last) throw new PluginFailure('not_found', 'That message is not in the chat.');
      const message = {
        role: 'user' as const,
        text: last.text,
        ...(last.files && { files: last.files }),
      };
      const next = `${saved.id}:${saved.thread + 1}`;
      if (await engine.redirect(await idle(scope, saved), thread(saved), next, message)) {
        saved.thread++;
      }
      saved.waiting = {};
      await save(scope, saved);
      work(scope, saved);
    },
    async pause(scope, jobId) {
      await halt(jobId);
      const saved = await load(scope, jobId);
      if (!ended.includes(saved.status)) await setStatus(scope, saved, 'paused');
    },
    async resume(scope, jobId) {
      const saved = await load(scope, jobId);
      if (saved.status !== 'paused' || active.has(jobId)) return;
      const limit = await engine.atLimit(await idle(scope, saved), thread(saved));
      work(scope, saved, limit ? true : undefined);
    },
    async stop(scope, jobId) {
      await halt(jobId);
      const saved = await load(scope, jobId);
      if (!ended.includes(saved.status)) await setStatus(scope, saved, 'stopped');
    },
    status: async (scope, jobId) => (await load(scope, jobId)).status,
    async unfinished(scope) {
      const found: { job: Job; status: JobStatus }[] = [];
      let after: string | undefined;
      do {
        const page = await core.store.find(scope, 'jobs', {
          where: [{ field: 'status', is: 'in', value: ['queued', 'running', 'waiting', 'paused'] }],
          ...(after !== undefined && { after }),
        });
        for (const { value } of page.items) {
          const { job, status } = value as unknown as Saved;
          found.push({ job, status });
        }
        after = page.next;
      } while (after !== undefined);
      return found;
    },
    /** Leaves running jobs as they are, to be carried on after the next start. */
    async close() {
      await Promise.all([...active.keys()].map(halt));
    },
  };
}

/** A framework plugin made from an engine. */
export function runtimePlugin(engine: (core: Core) => Engine, prepare?: () => void) {
  let running: ReturnType<typeof framework> | undefined;
  return definePlugin('framework', {
    async start(core) {
      prepare?.();
      running = framework(core, engine(core));
      return running;
    },
    async stop() {
      await running?.close();
    },
  });
}
