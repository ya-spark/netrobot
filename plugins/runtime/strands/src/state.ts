import type { ModelMessage } from '@netrobot/plugin-sdk';
import type { Run } from '@netrobot/plugin-sdk/agent';

/**
 * Where a job is, kept in the product's own storage. Strands keeps what it does in memory, so this
 * is what a job is carried on from after a wait or a restart.
 */
export interface State {
  /** Everything the model has been told and has said, up to the last finished step. */
  messages: ModelMessage[];
  /** How often the model has been asked. */
  steps: number;
  /** How often it may be, before the job stops to ask. */
  allowed: number;
  /** Set while the job has stopped to ask about that. */
  limit?: boolean;
  /**
   * The model's latest answer, while what it asked for is being done. It is saved before anything
   * is run, so that carrying on repeats the same calls with the same ids, and none acts twice.
   */
  said?: ModelMessage;
  /** What each of those calls gave back. */
  results?: { [callId: string]: string };
}

export const load = async (run: Run, thread: string) =>
  (await run.core.store.get(run.scope, 'threads', thread)) as State | undefined;

export const save = (run: Run, thread: string, state: State) =>
  run.core.store.put(run.scope, 'threads', thread, state as never);

/** The messages, with the latest step closed: what was not run is answered with `missing`. */
export function settled({ messages, said, results = {} }: State, missing: string): ModelMessage[] {
  if (!said) return messages;
  const answers = (said.toolCalls ?? []).map(({ id }): ModelMessage => ({
    role: 'tool',
    text: results[id] ?? missing,
    toolCallId: id,
  }));
  return [...messages, said, ...answers];
}
