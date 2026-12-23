import {
  Annotation,
  type BaseCheckpointSaver,
  END,
  interrupt,
  Send,
  START,
  StateGraph,
} from '@langchain/langgraph';
import {
  isPluginError,
  type Json,
  type ModelMessage,
  type ModelToolCall,
} from '@netrobot/plugin-sdk';
import { actions, ask, denied, type Run, unfinished, type Wait } from '@netrobot/plugin-sdk/agent';

export const State = Annotation.Root({
  /** Everything the model has been told and has said. */
  messages: Annotation<ModelMessage[]>({
    reducer: (before, added) => before.concat(added),
    default: () => [],
  }),
  /** How often the model has been asked. */
  steps: Annotation<number>({ reducer: (_, next) => next, default: () => 0 }),
  /** How often it may be, before the job stops to ask. */
  allowed: Annotation<number>({ reducer: (_, next) => next, default: () => 0 }),
});

/**
 * One job: ask the model, run what it asks for, and repeat until the task is finished. Each tool call is a step of its
 * own, so that one can wait for a person while the others carry on.
 */
export function graph(run: Run, checkpointer: BaseCheckpointSaver) {
  const { tell } = run;
  const perform = actions(run);

  async function think({ messages, steps, allowed }: typeof State.State) {
    let limit = allowed || run.maxSteps;
    if (steps >= limit) {
      interrupt<Wait>({ steps });
      limit = steps + run.maxSteps;
    }
    const said = await ask(run, messages);
    const more = said.toolCalls?.length ? undefined : await unfinished(run, messages, said);
    return { messages: more ? [said, more] : [said], steps: steps + 1, allowed: limit };
  }

  async function act({ request }: { request: ModelToolCall }) {
    let result: Json;
    try {
      result = await perform(request);
    } catch (error) {
      if (!isPluginError(error) || error.approvalId === undefined) throw error;
      // Ends this step until a person answers. It then starts again from the top.
      const answer = interrupt<Wait, 'allow' | 'deny'>({ approvalId: error.approvalId });
      if (answer !== 'deny') throw error;
      result = denied;
    }
    tell({ type: 'tool', id: request.id, action: request.name, reason: '', result });
    const message: ModelMessage = {
      role: 'tool',
      text: JSON.stringify(result),
      toolCallId: request.id,
    };
    return { messages: [message] };
  }

  return new StateGraph(State)
    .addNode('think', think)
    .addNode('act', act)
    .addEdge(START, 'think')
    .addConditionalEdges('think', ({ messages }) => {
      const last = messages.at(-1);
      if (last?.role === 'user') return 'think';
      const calls = last?.toolCalls ?? [];
      return calls.length === 0 ? END : calls.map((request) => new Send('act', { request }));
    })
    .addEdge('act', 'think')
    .compile({ checkpointer });
}
