import { Command } from '@langchain/langgraph';
import {
  type Core,
  definePlugin,
  healthy,
  type Id,
  type Job,
  type JobStatus,
  type ModelMessage,
  PluginFailure,
  type Runtime,
  type Scope,
  type Step,
  toFailure,
} from '@netrobot/plugin-sdk';
import { beginning } from './context.js';
import { graph, type Run, type Wait } from './graph.js';
import { StoreSaver } from './saver.js';
import { Slots } from './slots.js';

interface Saved {
  id: Id;
  job: Job;
  status: JobStatus;
  /** A new thread of LangGraph's each time the job is redirected. */
  thread: number;
  /** The interrupt behind each approval that is waited for. */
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

type Answers = Record<string, 'allow' | 'deny'> | true;

const ended: JobStatus[] = ['done', 'stopped', 'failed'];

function runtime(core: Core): Runtime & { close(): Promise<void> } {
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

  const config = (saved: Saved) => ({
    configurable: { thread_id: `${saved.id}:${saved.thread}` },
    // The job has its own limit on steps.
    recursionLimit: 1_000_000,
  });

  const open = (run: Run) => graph(run, new StoreSaver(core.store, run.scope));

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
    const app = open({
      core,
      scope,
      job,
      maxSteps,
      stop,
      tell: (step) => tell(saved.id, step),
    });
    const started = (await app.getState(config(saved))).createdAt !== undefined;
    const input = answers
      ? new Command<Answers, Record<string, unknown>, 'think' | 'act'>({ resume: answers })
      : started
        ? null
        : { messages: await beginning(core, scope, job) };
    stop.throwIfAborted();
    const state = await app.invoke(input, config(saved));
    stop.throwIfAborted();

    const { tasks } = await app.getState(config(saved));
    saved.waiting = {};
    let tooLong: number | undefined;
    for (const { id, value } of tasks.flatMap(({ interrupts }) => interrupts)) {
      const wait = value as Wait;
      if ('steps' in wait) tooLong = wait.steps;
      else {
        saved.waiting[wait.approvalId] = id!;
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
    await reply(scope, saved, state.messages.at(-1)?.text ?? '', `reply:${saved.id}`);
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
          const interruptId = saved.waiting[approvalId];
          if (interruptId !== undefined) resume[interruptId] = answer;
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
      const { maxSteps } = await settings(scope);
      const { signal } = new AbortController();
      const app = open({ core, scope, job: saved.job, maxSteps, stop: signal, tell: () => {} });
      const { values, tasks, createdAt } = await app.getState(config(saved));
      if (createdAt !== undefined) {
        const done = tasks.flatMap(
          ({ result }) => (result as { messages?: ModelMessage[] } | undefined)?.messages ?? [],
        );
        const messages: ModelMessage[] = [...(values as { messages: ModelMessage[] }).messages];
        messages.push(...done.filter(({ role }) => role === 'tool'));
        const answered = new Set(messages.map(({ toolCallId }) => toolCallId));
        for (const { id } of messages.flatMap(({ toolCalls = [] }) => toolCalls)) {
          if (answered.has(id)) continue;
          const text = 'Not done, because the user sent a new message.';
          messages.push({ role: 'tool', text, toolCallId: id });
        }
        const added = await core.chats.messages(scope, saved.job.chatId);
        let last = added.items.find(({ id }) => id === messageId);
        for (let after = added.next; !last && after !== undefined;) {
          const page = await core.chats.messages(scope, saved.job.chatId, after);
          last = page.items.find(({ id }) => id === messageId);
          after = page.next;
        }
        if (!last) throw new PluginFailure('not_found', 'That message is not in the chat.');
        messages.push({ role: 'user', text: last.text, ...(last.files && { files: last.files }) });
        saved.thread++;
        const fresh = open({ core, scope, job: saved.job, maxSteps, stop: signal, tell: () => {} });
        await fresh.updateState(config(saved), { messages }, '__start__');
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
      const { maxSteps } = await settings(scope);
      const { signal } = new AbortController();
      const app = open({ core, scope, job: saved.job, maxSteps, stop: signal, tell: () => {} });
      const { tasks } = await app.getState(config(saved));
      const limit = tasks
        .flatMap(({ interrupts }) => interrupts)
        .find(({ value }) => 'steps' in (value as Wait));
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

export function langgraph() {
  let running: ReturnType<typeof runtime> | undefined;
  return definePlugin('runtime', {
    async start(core) {
      // LangGraph's own tracing service stays off, whatever the computer's variables say.
      process.env['LANGSMITH_TRACING'] = 'false';
      process.env['LANGCHAIN_TRACING_V2'] = 'false';
      running = runtime(core);
      return running;
    },
    async stop() {
      await running?.close();
    },
  });
}

export default langgraph();
