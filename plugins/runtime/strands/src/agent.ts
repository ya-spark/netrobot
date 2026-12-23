import { isPluginError, type Json, type ModelToolCall } from '@netrobot/plugin-sdk';
import {
  actions,
  type Answers,
  ask,
  beginning,
  denied,
  type Outcome,
  type Run,
  unfinished,
} from '@netrobot/plugin-sdk/agent';
import {
  Agent,
  type BaseModelConfig,
  Model,
  type ModelStreamEvent,
  TextBlock,
  Tool,
  type ToolContext,
  ToolResultBlock,
  type ToolSpec,
  type ToolStreamGenerator,
} from '@strands-agents/sdk';
import { load, save, settled, type State } from './state.js';

/** What the tools and the model of one stretch of work share. */
interface Work {
  run: Run;
  state: State;
  keep(): Promise<void>;
  answers: Exclude<Answers, true>;
  perform: (request: ModelToolCall) => Promise<Json>;
  waits: Outcome['waits'];
  /** Whether Strands has been given the saved answer in this stretch of work. */
  given: boolean;
  /**
   * Gives Strands a tool for each thing asked for, and returns the calls under the names it
   * knows them by. Its names may not hold the dots that the gateway's do. What the gateway does
   * not list goes to it all the same, so that it is the one to refuse.
   */
  call(request: ModelToolCall): ModelToolCall;
  /** Strands turns what is thrown inside it into its own errors, so the first one is kept. */
  failure?: { error: unknown };
  text: string;
}

/** The models of NetroBot's plugins, as Strands sees a model. */
class NetroBotModel extends Model<BaseModelConfig> {
  constructor(private readonly work: Work) {
    super();
  }

  override updateConfig(): void {}

  override getConfig(): BaseModelConfig {
    return { modelId: 'netrobot' };
  }

  /** What Strands passes in is not used: the saved state is what the model is told. */
  override async *stream(): AsyncIterable<ModelStreamEvent> {
    const { work } = this;
    try {
      const { text, toolCalls = [] } = await next(work);
      yield* events({ text, toolCalls: toolCalls.map((request) => work.call(request)) });
    } catch (error) {
      work.failure ??= { error };
      throw error;
    }
  }
}

/** The model's next answer, or the saved one whose calls are still being worked on. */
async function next(work: Work) {
  const { run, state } = work;
  run.stop.throwIfAborted();
  if (work.failure) throw work.failure.error;
  if (state.said) {
    // A saved answer is given to Strands once. When it asks again, it has done with the calls.
    if (!work.given) {
      work.given = true;
      return state.said;
    }
    state.messages = settled(state, 'That tool cannot be used.');
    delete state.said;
    delete state.results;
    await work.keep();
  }
  while (true) {
    if (state.steps >= state.allowed) {
      state.limit = true;
      await work.keep();
      work.waits.push({ key: 'limit', wait: { steps: state.steps } });
      return { role: 'assistant' as const, text: '' };
    }
    const said = await ask(run, state.messages);
    const more = said.toolCalls?.length ? undefined : await unfinished(run, state.messages, said);
    state.steps++;
    if (more) {
      // Strands ends at an answer without calls, so it is not shown one that is not the last.
      state.messages = [...state.messages, said, more];
      await work.keep();
      continue;
    }
    if (said.toolCalls?.length) state.said = said;
    else work.text = said.text;
    work.given = true;
    await work.keep();
    return said;
  }
}

function* events({ text, toolCalls = [] }: { text: string; toolCalls?: ModelToolCall[] }) {
  yield { type: 'modelMessageStartEvent', role: 'assistant' } as ModelStreamEvent;
  if (text || toolCalls.length === 0) {
    yield { type: 'modelContentBlockStartEvent' } as ModelStreamEvent;
    yield {
      type: 'modelContentBlockDeltaEvent',
      delta: { type: 'textDelta', text },
    } as ModelStreamEvent;
    yield { type: 'modelContentBlockStopEvent' } as ModelStreamEvent;
  }
  for (const { id, name, input } of toolCalls) {
    yield {
      type: 'modelContentBlockStartEvent',
      start: { type: 'toolUseStart', name, toolUseId: id },
    } as ModelStreamEvent;
    yield {
      type: 'modelContentBlockDeltaEvent',
      delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) },
    } as ModelStreamEvent;
    yield { type: 'modelContentBlockStopEvent' } as ModelStreamEvent;
  }
  yield {
    type: 'modelMessageStopEvent',
    stopReason: toolCalls.length > 0 ? 'toolUse' : 'endTurn',
  } as ModelStreamEvent;
}

/** One of the gateway's tools, as Strands sees a tool. It can stop to wait for a person. */
class GatewayTool extends Tool {
  override readonly description: string;
  override readonly toolSpec: ToolSpec;

  constructor(
    private readonly work: Work,
    override readonly name: string,
    /** What the gateway calls it. */
    private readonly gatewayName: string,
  ) {
    super();
    this.description = gatewayName;
    // The model is told of the gateway's own tools, so nothing here is read by one.
    this.toolSpec = { name, description: gatewayName, inputSchema: { type: 'object' } };
  }

  // eslint-disable-next-line require-yield
  override async *stream(context: ToolContext): ToolStreamGenerator {
    const { toolUseId, input } = context.toolUse;
    const { run, state, answers } = this.work;
    let text = state.results?.[toolUseId];
    if (text === undefined) {
      let result: Json;
      try {
        run.stop.throwIfAborted();
        result = await this.work.perform({
          id: toolUseId,
          name: this.gatewayName,
          input: input as Json,
        });
      } catch (error) {
        const approvalId = isPluginError(error) ? error.approvalId : undefined;
        const answer = approvalId === undefined ? undefined : answers[toolUseId];
        if (approvalId !== undefined && answer === 'deny') result = denied;
        else {
          if (approvalId !== undefined && answer === undefined) {
            this.work.waits.push({ key: toolUseId, wait: { approvalId } });
          } else this.work.failure ??= { error };
          // Stops Strands once the other calls of this step have ended.
          context.interrupt({ name: toolUseId });
          throw error;
        }
      }
      run.tell({ type: 'tool', id: toolUseId, action: this.gatewayName, reason: '', result });
      text = JSON.stringify(result);
      (state.results ??= {})[toolUseId] = text;
      await this.work.keep();
    }
    return new ToolResultBlock({
      toolUseId,
      status: 'success',
      content: [new TextBlock(text)],
    });
  }
}

/** Works on a job with a Strands agent, until it is done or has to wait. */
export async function advance(run: Run, thread: string, answers?: Answers): Promise<Outcome> {
  const { core, scope, job, stop, maxSteps } = run;
  const state = (await load(run, thread)) ?? {
    messages: await beginning(core, scope, job),
    steps: 0,
    allowed: maxSteps,
  };
  if (answers === true) state.allowed = state.steps + maxSteps;
  delete state.limit;

  // One save at a time, as several tools can end together.
  let saving = Promise.resolve();
  const work: Work = {
    run,
    state,
    keep: () => (saving = saving.then(() => save(run, thread, state))),
    answers: typeof answers === 'object' ? answers : {},
    perform: actions(run),
    waits: [],
    given: false,
    text: '',
    call(request) {
      let alias = aliases.get(request.name);
      if (alias === undefined) {
        alias = `tool-${aliases.size}`;
        aliases.set(request.name, alias);
        tools.add(new GatewayTool(work, alias, request.name));
      }
      return { ...request, name: alias };
    },
  };
  await work.keep();

  const agent = new Agent({
    model: new NetroBotModel(work),
    // Only what the gateway gives: none of the framework's own tools, plugins or printing.
    tools: [],
    printer: false,
    sandbox: false,
    retryStrategy: null,
    // The chat is fitted to the model by NetroBot, so Strands leaves it as it is.
    contextManager: false,
  });
  const tools = agent.toolRegistry;
  const aliases = new Map<string, string>();

  stop.throwIfAborted();
  try {
    // Strands wants some text to start on. The model is told the saved messages, not this.
    await agent.invoke('Go on.', { cancelSignal: stop });
  } catch (error) {
    stop.throwIfAborted();
    throw work.failure ? work.failure.error : error;
  }
  stop.throwIfAborted();
  if (work.failure) throw work.failure.error;
  return { waits: work.waits, text: work.text };
}
