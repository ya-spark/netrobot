import { spawn } from 'node:child_process';
import { isAbsolute, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  client,
  type ClientConnection,
  methods,
  ndJsonStream,
  type RequestPermissionRequest,
  type SessionUpdate,
} from '@agentclientprotocol/sdk';
import { type Action, type Json, PluginFailure } from '@netro-runtime/plugin-sdk';
import { createTwoFilesPatch } from 'diff';

export interface TaskOptions {
  /** Such as "netro". */
  command: string;
  args?: string[];
  env?: Record<string, string>;
  folder: string;
  mode: string;
  /** What the person wants, in words. */
  text: string;
  /** To go on in an earlier chat. */
  chat?: string | undefined;
}

export interface Question {
  action: Action;
  answer(yes: boolean): void;
}

export interface Result {
  chat: string;
  status: 'done' | 'stopped';
  answer: string;
  changed: string[];
}

const failed = (message: string) => new PluginFailure('failed', message);

/** One task for Netro Code, which is another program, over the Agent Client Protocol. */
export class Task {
  readonly folder: string;
  chat = '';
  used = Date.now();
  /** What waits for the person. Netro Code asks one thing at a time. */
  question: Question | undefined;
  readonly result: Promise<Result>;
  private readonly kinds = new Map<string, string>();
  private readonly changed = new Set<string>();
  private text = '';
  private started: () => void = () => undefined;
  /** Once it has a chat, or has failed before that. */
  readonly begun = new Promise<void>((done) => (this.started = done));
  private connection: ClientConnection | undefined;
  private wake: () => void = () => undefined;
  private isOver = false;
  private end: () => void = () => undefined;

  constructor(private readonly options: TaskOptions) {
    this.folder = options.folder;
    this.result = this.run().finally(() => {
      this.isOver = true;
      this.question = undefined;
      this.started();
      this.end();
      this.wake();
    });
    // Whoever asks for the result hears of it.
    this.result.catch(() => undefined);
  }

  /** Until there is a question or the task is over. False if the time was up first. */
  async news(ms: number): Promise<boolean> {
    this.used = Date.now();
    if (this.question || this.isOver) return true;
    let timer: NodeJS.Timeout | undefined;
    const found = await new Promise<boolean>((done) => {
      this.wake = () => done(true);
      timer = setTimeout(() => done(false), ms);
    });
    clearTimeout(timer);
    return found;
  }

  /** What was not allowed until now is not allowed any more. */
  async stop(): Promise<void> {
    if (this.isOver) return;
    this.question?.answer(false);
    if (this.connection && this.chat)
      await this.connection.agent
        .notify(methods.agent.session.cancel, { sessionId: this.chat })
        .catch(() => undefined);
    this.end();
    await this.result.catch(() => undefined);
  }

  private async run(): Promise<Result> {
    const { command, args = [], env, folder, mode, text, chat } = this.options;
    // On Windows, what npm installs is a script, and only the shell can start it.
    const inShell = process.platform === 'win32' && !/\.exe$/i.test(command);
    const child = spawn(inShell ? `"${command}"` : command, [...args, 'code', '--acp'], {
      ...{ cwd: folder, shell: inShell, windowsHide: true },
      env: { ...process.env, ...env },
    });
    let said = '';
    child.stderr
      .setEncoding('utf8')
      .on('data', (part: string) => (said = (said + part).slice(-2000)));
    child.stdin.on('error', () => undefined);
    const gone = new Promise<never>((_done, failing) => {
      child.once('error', (error: NodeJS.ErrnoException) =>
        failing(
          error.code === 'ENOENT'
            ? new PluginFailure(
                'unavailable',
                'Netro Code was not found on the computer that NetroBot runs on. The user can install it, or give its place in the settings of the plugin.',
              )
            : failed(error.message),
        ),
      );
      child.once('close', () => failing(failed(said.trim() || 'Netro Code has ended.')));
      const slow = setTimeout(
        () => failing(failed('Netro Code did not start within a minute.')),
        60_000,
      );
      void this.begun.then(() => clearTimeout(slow));
    });
    gone.catch(() => undefined);

    const connection = client({ name: 'netrobot' })
      .onNotification(methods.client.session.update, ({ params }) => this.update(params.update))
      .onRequest(methods.client.session.requestPermission, async ({ params }) => {
        const yes = await this.ask(params);
        // Never for always: that is a rule of Netro Code, which a person makes there.
        const kind = yes ? 'allow_once' : 'reject_once';
        const option = params.options.find((one) => one.kind === kind);
        return {
          outcome: option
            ? { outcome: 'selected', optionId: option.optionId }
            : { outcome: 'cancelled' },
        };
      })
      .connect(
        ndJsonStream(
          Writable.toWeb(child.stdin),
          Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
        ),
      );
    this.connection = connection;
    // It ends by itself, after it has written down what it was doing.
    this.end = () => {
      connection.close();
      child.stdin.end();
    };

    const { agent } = connection;
    const work = async (): Promise<Result> => {
      await agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { session } = methods.agent;
      if (chat === undefined) {
        const made = await agent.request(session.new, { cwd: folder, mcpServers: [] });
        this.chat = made.sessionId;
      } else {
        await agent.request(session.load, { sessionId: chat, cwd: folder, mcpServers: [] });
        this.chat = chat;
      }
      this.started();
      const sessionId = this.chat;
      await agent.request(session.setConfigOption, { sessionId, configId: 'mode', value: mode });
      // What was said before is not the answer.
      this.text = '';
      this.changed.clear();
      const { stopReason } = await agent.request(session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text }],
      });
      return {
        chat: sessionId,
        status: stopReason === 'end_turn' ? 'done' : 'stopped',
        answer: this.text.trim(),
        changed: [...this.changed],
      };
    };
    const working = work();
    working.catch(() => undefined);
    try {
      return await Promise.race([working, gone]);
    } catch (error) {
      if (error instanceof PluginFailure) throw error;
      const { code, data, message } = error as { code?: number; data?: unknown; message: string };
      // The code of the protocol for "sign in first".
      if (code === -32_000)
        throw new PluginFailure(
          'unavailable',
          'Netro Code has no AI model yet. The user has to run "netro code --setup" in a terminal once.',
        );
      // When the program has ended, what it said last is why. That can come a moment later.
      if (code === undefined)
        await Promise.race([gone, new Promise((done) => setTimeout(done, 2000).unref())]);
      throw failed(typeof data === 'string' ? data : message);
    }
  }

  private update(update: SessionUpdate): void {
    if (update.sessionUpdate === 'agent_message_chunk') {
      if (update.content.type === 'text') this.text += update.content.text;
    } else if (
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'tool_call_update'
    ) {
      if (update.kind) this.kinds.set(update.toolCallId, update.kind);
      // What it says after its last step is the answer.
      if (update.sessionUpdate === 'tool_call') this.text = '';
      for (const part of update.content ?? [])
        if (part.type === 'diff') this.changed.add(relative(this.options.folder, part.path));
    }
  }

  private ask(asked: RequestPermissionRequest): Promise<boolean> {
    return new Promise((done) => {
      this.question = {
        action: this.actionOf(asked),
        answer: (yes) => {
          this.question = undefined;
          done(yes);
        },
      };
      this.wake();
    });
  }

  /** What the person is asked in NetroBot, with all that Netro Code would show. */
  private actionOf({ toolCall }: RequestPermissionRequest): Action {
    const { folder } = this.options;
    const kind = toolCall.kind ?? this.kinds.get(toolCall.toolCallId);
    const content = toolCall.content ?? [];
    const summary = `Netro Code: ${toolCall.title ?? 'Is this right?'}`;
    const texts = content.flatMap((part) =>
      part.type === 'content' && part.content.type === 'text' ? [part.content.text] : [],
    );
    const diffs = content.flatMap((part) => (part.type === 'diff' ? [part] : []));
    const isInside = diffs.every(({ path }) => {
      const way = relative(folder, path);
      return way !== '' && !way.startsWith('..') && !isAbsolute(way);
    });
    const details: Json = {
      folder,
      ...(texts.length > 0 && { what: texts.join('\n') }),
      ...(diffs.length > 0 && {
        change: diffs
          .map(({ path, oldText, newText }) => {
            const name = relative(folder, path);
            const patch = createTwoFilesPatch(name, name, oldText ?? '', newText, '', '', {
              context: 3,
            });
            // Without the two lines that only programs need.
            return patch.slice(patch.indexOf('---'));
          })
          .join('\n'),
      }),
    };
    // Not "change", which NetroBot allows by itself. A rule of the person can allow changes to files
    // in this folder. Anything else it has to name exactly.
    if (kind === 'edit' && diffs.length > 0 && isInside)
      return {
        ...{ name: 'netro-code.change', effect: 'run', summary, details },
        targets: { folder: [folder] },
      };
    const command = [summary, ...texts, ...diffs.map(({ path }) => path)].join('\n');
    return {
      ...{ name: 'netro-code.run', effect: 'run', summary, details },
      targets: { command: [command], folder: [folder] },
    };
  }
}
