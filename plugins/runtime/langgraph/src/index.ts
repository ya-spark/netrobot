import { Command } from '@langchain/langgraph';
import type { ModelMessage } from '@netrobot/plugin-sdk';
import {
  beginning,
  type Engine,
  notDone,
  runtimePlugin,
  type Run,
  type Wait,
} from '@netrobot/plugin-sdk/agent';
import { graph } from './graph.js';
import { StoreSaver } from './saver.js';

const config = (thread: string) => ({
  configurable: { thread_id: thread },
  // The job has its own limit on steps.
  recursionLimit: 1_000_000,
});

const open = (run: Run) => graph(run, new StoreSaver(run.core.store, run.scope));

const engine: Engine = {
  async advance(run, thread, answers) {
    const { core, scope, job, stop } = run;
    const app = open(run);
    const started = (await app.getState(config(thread))).createdAt !== undefined;
    const input = answers
      ? new Command<typeof answers, Record<string, unknown>, 'think' | 'act'>({ resume: answers })
      : started
        ? null
        : { messages: await beginning(core, scope, job) };
    stop.throwIfAborted();
    const state = await app.invoke(input, config(thread));
    stop.throwIfAborted();

    const { tasks } = await app.getState(config(thread));
    const waits = tasks
      .flatMap(({ interrupts }) => interrupts)
      .map(({ id, value }) => ({ key: id!, wait: value as Wait }));
    return { waits, text: state.messages.at(-1)?.text ?? '' };
  },

  async redirect(run, thread, next, message) {
    const { values, tasks, createdAt } = await open(run).getState(config(thread));
    if (createdAt === undefined) return false;
    const done = tasks.flatMap(
      ({ result }) => (result as { messages?: ModelMessage[] } | undefined)?.messages ?? [],
    );
    const messages: ModelMessage[] = [...(values as { messages: ModelMessage[] }).messages];
    messages.push(...done.filter(({ role }) => role === 'tool'));
    const answered = new Set(messages.map(({ toolCallId }) => toolCallId));
    for (const { id } of messages.flatMap(({ toolCalls = [] }) => toolCalls)) {
      if (!answered.has(id)) messages.push({ role: 'tool', text: notDone, toolCallId: id });
    }
    messages.push(message);
    await open(run).updateState(config(next), { messages }, '__start__');
    return true;
  },

  async atLimit(run, thread) {
    const { tasks } = await open(run).getState(config(thread));
    return tasks
      .flatMap(({ interrupts }) => interrupts)
      .some(({ value }) => 'steps' in (value as Wait));
  },
};

export function langgraph() {
  return runtimePlugin(
    () => engine,
    () => {
      // LangGraph's own tracing service stays off, whatever the computer's variables say.
      process.env['LANGSMITH_TRACING'] = 'false';
      process.env['LANGCHAIN_TRACING_V2'] = 'false';
    },
  );
}

export default langgraph();
