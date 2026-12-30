import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import {
  type Core,
  definePlugin,
  healthy,
  isPluginError,
  type Json,
  PluginFailure,
  type Scope,
  type ToolInfo,
  type Tools,
} from '@netro-runtime/plugin-sdk';
import { Task, type TaskOptions } from './task.js';

/** A person may take their time to allow something. */
const longestIdle = 2 * 60 * 60_000;

const tools: ToolInfo[] = [
  {
    name: 'code_task',
    description:
      'Gives a coding task to Netro Code, another assistant that reads and changes code, runs tests and uses git in a project folder on this computer. Say what is wanted and what matters about it, as it does not see this chat. The user is asked about each change. It takes minutes. If "status" is "working", go on with wait_for_code_task until it is done.',
    input: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'The whole path of the project.' },
        task: { type: 'string', description: 'The task, in full.' },
        chat: { type: 'string', description: 'To go on with an earlier task, its "chat".' },
      },
      required: ['folder', 'task'],
    },
  },
  {
    name: 'wait_for_code_task',
    description: 'Waits for a task that Netro Code is still working on, and gives what came of it.',
    input: {
      type: 'object',
      properties: { chat: { type: 'string', description: 'The "chat" from code_task.' } },
      required: ['chat'],
    },
  },
];

interface Open {
  task: Task;
  owner: string;
  /** The call that began it, which comes again after the person has answered. */
  call: string;
  jobId: string | undefined;
  /** So that no answer to a question counts for another. */
  key: string;
  asked: number;
}

export interface NetroCodeOptions extends Pick<TaskOptions, 'args' | 'env'> {
  command?: string;
  /** Milliseconds until a call gives back that it is still working. A call has ten minutes. */
  patience?: number;
}

export function netroCodeTools(core: Core, options: NetroCodeOptions = {}) {
  const { patience = 8 * 60_000 } = options;
  const open = new Set<Open>();

  const ownerOf = ({ workspaceId, agentId, userId }: Scope) =>
    `${workspaceId}/${agentId ?? userId ?? ''}`;

  async function end(one: Open): Promise<void> {
    open.delete(one);
    await one.task.stop();
  }

  const clock = setInterval(() => {
    for (const one of open) if (Date.now() - one.task.used > longestIdle) void end(one);
  }, 60_000);
  clock.unref();

  async function begin(scope: Scope, call: string, given: Record<string, unknown>) {
    const { folder, task: text, chat } = given;
    if (typeof folder !== 'string' || !isAbsolute(folder))
      throw new PluginFailure('invalid', 'Give the whole path of the folder.');
    if (typeof text !== 'string' || text.trim() === '')
      throw new PluginFailure('invalid', 'Give the task.');
    if (chat !== undefined && typeof chat !== 'string')
      throw new PluginFailure('invalid', 'Give "chat" as it was.');
    const place = resolve(folder);
    if (!(await stat(place).catch(() => undefined))?.isDirectory())
      throw new PluginFailure('not_found', `There is no folder ${place}.`);
    // Two at once in one folder would get in each other's way.
    if ([...open].some(({ task }) => task.folder === place))
      throw new PluginFailure('unavailable', 'Netro Code is already working in that folder.');
    const settings = (await core.settings(scope)) as { mode?: string; command?: string } | null;
    const mode = settings?.mode ?? 'ask';
    const command = options.command ?? (settings?.command || 'netro');
    const details = { folder: place, task: text, mode, ...(chat !== undefined && { chat }) };

    let one: Open | undefined;
    await core.act(
      scope,
      `${call}/start`,
      {
        name: 'netro-code.start',
        effect: 'run',
        summary: `Let Netro Code work in ${place}`,
        details,
        // A rule can allow this for one folder, and only as it is set up now.
        targets: { command: [`netro code (${mode}) in ${place}`] },
      },
      async (allowed) => {
        same(allowed, details);
        const { args, env } = options;
        one = {
          task: new Task({
            ...{ command, folder: place, mode, text, chat },
            ...(args && { args }),
            ...(env && { env }),
          }),
          ...{ owner: ownerOf(scope), call, jobId: scope.jobId, key: randomUUID(), asked: 0 },
        };
        open.add(one);
        return null;
      },
    );
    if (!one)
      // It was begun before, by a NetroBot that has ended since.
      throw new PluginFailure(
        'failed',
        'NetroBot was started again while Netro Code was working, so the task was cut off. What it changed until then is still there. Tell the user, and ask whether to give it the task again.',
      );
    return one;
  }

  /** Passes on what it asks, until it is done. The answers are always those of the person. */
  async function follow(scope: Scope, one: Open): Promise<Json> {
    const { task } = one;
    // Without its chat, nobody could ask for the result later.
    await task.begun;
    const until = Date.now() + patience;
    for (;;) {
      if (!(await task.news(until - Date.now())))
        return { status: 'working', chat: task.chat, note: 'Use wait_for_code_task to go on.' };
      const { question } = task;
      if (!question) break;
      const { action, answer } = question;
      try {
        await core.act(scope, `${one.key}/${one.asked}`, action, async (allowed) => {
          same(allowed, action.details);
          return null;
        });
      } catch (error) {
        // The question stays, and this call comes again when the person has answered.
        if (isPluginError(error) && error.code === 'needs_approval') throw error;
        if (!isPluginError(error) || error.code === 'unavailable') throw error;
        one.asked++;
        answer(false);
        continue;
      }
      one.asked++;
      answer(true);
    }
    open.delete(one);
    return { ...(await task.result) };
  }

  const all: Tools = {
    ...healthy,
    list: async () => tools,
    async call(scope, { id, tool, input }) {
      const given = (input ?? {}) as Record<string, unknown>;
      const own = [...open].filter(({ owner }) => owner === ownerOf(scope));
      if (tool === 'code_task') {
        const one = own.find(({ call }) => call === id) ?? (await begin(scope, id, given));
        return follow(scope, one);
      }
      if (tool === 'wait_for_code_task') {
        const one = own.find(({ task }) => task.chat !== '' && task.chat === given['chat']);
        if (!one)
          throw new PluginFailure('not_found', 'No task with that chat is being worked on.');
        return follow(scope, one);
      }
      throw new PluginFailure('not_found', 'There is no such tool.');
    },
  };
  return {
    tools: all,
    /** Nobody is there to answer its questions any more. */
    async jobEnded(jobId: string) {
      await Promise.all([...open].filter((one) => one.jobId === jobId).map(end));
    },
    async stop() {
      clearInterval(clock);
      await Promise.all([...open].map(end));
    },
  };
}

function same(allowed: Json, asked: Json): void {
  if (JSON.stringify(allowed) !== JSON.stringify(asked))
    throw new PluginFailure(
      'invalid',
      'This cannot be changed here. Allow it as it is, or deny it.',
    );
}

let now: ReturnType<typeof netroCodeTools> | undefined;

export default definePlugin('tools', {
  async start(core) {
    const made = netroCodeTools(core);
    now = made;
    await core.events.on('job.finished', async (_scope, { jobId, status }) => {
      if (['done', 'stopped', 'failed'].includes(status)) await made.jobEnded(jobId);
    });
    return made.tools;
  },
  async stop() {
    await now?.stop();
  },
});
