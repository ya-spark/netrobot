import type {
  Core,
  Id,
  Job,
  JobStatus,
  Json,
  ModelMessage,
  ModelToolCall,
  Framework,
  Scope,
  Step,
} from '../index.js';
import { healthy, isPluginError, PluginFailure, toFailure } from '../index.js';
import { records } from './records.js';

interface Saved {
  id: Id;
  job: Job;
  status: JobStatus;
  /** What the model has been told and has said, after the chat itself. */
  turns: ModelMessage[];
  /** What it asked for and has no result yet. */
  open: ModelToolCall[];
  /** The approval each waiting call needs. */
  waiting: { [callId: Id]: Id };
}

const ended: JobStatus[] = ['done', 'stopped', 'failed'];

/** The smallest framework that follows every rule. It has no memories, skills or summaries. */
export async function exampleFramework(core: Core): Promise<Framework> {
  const jobs = records<Saved>(core.store, 'jobs');
  /** Jobs this copy is working on. Aborting one stops it before its next action. */
  const active = new Map<Id, { stop: AbortController; begun: boolean; finished: Promise<void> }>();
  const watchers = new Map<Id, Set<(step?: Step) => void>>();
  const chatQueue = new Map<Id, Promise<void>>();

  const tell = (jobId: Id, step?: Step) => watchers.get(jobId)?.forEach((watch) => watch(step));

  async function load(scope: Scope, jobId: Id): Promise<Saved> {
    const saved = await jobs.get(scope, jobId);
    if (!saved) throw new PluginFailure('not_found', 'That job does not exist.');
    return saved;
  }

  async function setStatus(scope: Scope, saved: Saved, status: JobStatus) {
    saved.status = status;
    await jobs.put(scope, saved);
    if (ended.includes(status) || status === 'waiting') {
      if (ended.includes(status)) {
        await core.events.emit(scope, 'job.finished', { jobId: saved.id, status });
      }
      tell(saved.id);
    }
  }

  /** Works on a job in the background, after earlier ones in the same chat. */
  function work(scope: Scope, saved: Saved) {
    const { id } = saved;
    const stop = new AbortController();
    const before = chatQueue.get(saved.job.chatId) ?? Promise.resolve();
    const finished = before.then(async () => {
      if (!stop.signal.aborted) {
        active.get(id)!.begun = true;
        await run(scope, saved, stop.signal).catch(async (error: unknown) => {
          if (stop.signal.aborted) return;
          tell(id, { type: 'error', message: toFailure(error).message });
          await setStatus(scope, saved, 'failed');
        });
      }
      if (active.get(id)?.stop === stop) active.delete(id);
    });
    active.set(id, { stop, begun: false, finished });
    chatQueue.set(saved.job.chatId, finished);
  }

  async function run(scope: Scope, saved: Saved, signal: AbortSignal) {
    await setStatus(scope, saved, 'running');
    const agent = await (await core.use('agents')).get(scope, saved.job.agentId);
    if (!agent?.model) throw new PluginFailure('invalid', 'This agent has no AI model.');
    const models = await core.use('models', agent.model.pluginId);
    const gateways = await core.use('gateways');
    const tools = await gateways.toolsFor(scope);
    const messages: ModelMessage[] = [
      { role: 'system', text: agent.instructions },
      ...(await history(scope, saved.job)),
    ];

    while (true) {
      for (const call of [...saved.open]) {
        signal.throwIfAborted();
        const request = { id: `${saved.id}/${call.id}`, tool: call.name, input: call.input };
        try {
          const result = await gateways.call(scope, request);
          await answered(scope, saved, call, result);
        } catch (error) {
          if (!isPluginError(error)) throw error;
          if (error.code === 'needs_approval' && error.approvalId !== undefined) {
            saved.waiting[call.id] = error.approvalId;
            await jobs.put(scope, saved);
            tell(saved.id, { type: 'waiting', approvalId: error.approvalId });
          } else {
            await answered(scope, saved, call, { error: error.message });
          }
        }
      }
      signal.throwIfAborted();
      if (saved.open.length > 0) return setStatus(scope, saved, 'waiting');

      let text = '';
      const toolCalls: ModelToolCall[] = [];
      const request = { model: agent.model.model, messages: [...messages, ...saved.turns], tools };
      for await (const part of models.run(scope, request)) {
        signal.throwIfAborted();
        if (part.type === 'tool') toolCalls.push(part.call);
        if (part.type !== 'text') continue;
        text += part.text;
        tell(saved.id, part);
      }
      signal.throwIfAborted();
      saved.turns.push({ role: 'assistant', text, toolCalls });
      saved.open = toolCalls;
      if (toolCalls.length === 0) {
        const { chatId } = saved.job;
        const reply = { chatId, from: 'agent', text, jobId: saved.id } as const;
        await core.chats.add(scope, reply, `reply:${saved.id}`);
        return setStatus(scope, saved, 'done');
      }
      await jobs.put(scope, saved);
    }
  }

  async function answered(scope: Scope, saved: Saved, call: ModelToolCall, result: Json) {
    saved.turns.push({ role: 'tool', text: JSON.stringify(result), toolCallId: call.id });
    saved.open = saved.open.filter(({ id }) => id !== call.id);
    delete saved.waiting[call.id];
    await jobs.put(scope, saved);
    tell(saved.id, { type: 'tool', action: call.name, reason: '', result });
  }

  /** The chat up to the message this job answers. */
  async function history(scope: Scope, job: Job): Promise<ModelMessage[]> {
    const found: ModelMessage[] = [];
    let after: string | undefined;
    do {
      const page = await core.chats.messages(scope, job.chatId, after);
      for (const { id, from, text } of page.items) {
        found.push({ role: from === 'user' ? 'user' : 'assistant', text });
        if (id === job.messageId) return found;
      }
      after = page.next;
    } while (after !== undefined);
    throw new PluginFailure('not_found', 'The message to answer is not in the chat.');
  }

  /** Stops work at once. An action that has begun is allowed to end. */
  async function halt(jobId: Id) {
    const running = active.get(jobId);
    active.delete(jobId);
    running?.stop.abort(new PluginFailure('failed', 'Stopped.'));
    // A queued job has nothing to finish, and must not wait for the one before it.
    if (running?.begun) await running.finished;
  }

  return {
    ...healthy,
    async start(scope, job) {
      if (active.has(job.id)) return;
      const saved = (await jobs.get(scope, job.id)) ?? {
        id: job.id,
        job,
        status: 'queued',
        turns: [],
        open: [],
        waiting: {},
      };
      if (!['queued', 'running', 'failed'].includes(saved.status)) return;
      await jobs.put(scope, saved);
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
        const { status } = await load(scope, jobId);
        if ((ended.includes(status) || status === 'waiting') && !active.has(jobId)) return;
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
      await active.get(jobId)?.finished;
      const saved = await load(scope, jobId);
      if (saved.status !== 'waiting') return;
      for (const { approvalId, answer } of answers) {
        const call = saved.open.find(({ id }) => saved.waiting[id] === approvalId);
        if (call && answer === 'deny') {
          await answered(scope, saved, call, { error: 'The user said no.' });
        }
      }
      work(scope, saved);
    },
    async redirect(scope, jobId, messageId) {
      await halt(jobId);
      const saved = await load(scope, jobId);
      if (ended.includes(saved.status)) return;
      saved.job.messageId = messageId;
      work(scope, saved);
    },
    async pause(scope, jobId) {
      await halt(jobId);
      const saved = await load(scope, jobId);
      if (!ended.includes(saved.status)) await setStatus(scope, saved, 'paused');
    },
    async resume(scope, jobId) {
      const saved = await load(scope, jobId);
      if (saved.status === 'paused') work(scope, saved);
    },
    async stop(scope, jobId) {
      await halt(jobId);
      const saved = await load(scope, jobId);
      if (!ended.includes(saved.status)) await setStatus(scope, saved, 'stopped');
    },
    status: async (scope, jobId) => (await load(scope, jobId)).status,
    async unfinished(scope) {
      const all = await jobs.all(scope);
      return all
        .filter(({ status }) => !ended.includes(status))
        .map(({ job, status }) => ({ job, status }));
    },
  };
}
