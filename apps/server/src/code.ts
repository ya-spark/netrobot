import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  client,
  type ClientConnection,
  type LoadSessionResponse,
  methods,
  ndJsonStream,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
  type ToolCallContent,
} from '@agentclientprotocol/sdk';
import { PluginFailure, type Scope } from '@netro-runtime/contracts';
import type {
  CodeChat,
  CodeDiff,
  CodeItem,
  CodeNews,
  CodeOption,
  CodeProject,
  CodeProjects,
  CodeQuestion,
} from '@netrobot/api';
import type { NetroBot } from '@netrobot/core';
import { createTwoFilesPatch } from 'diff';
import type { FastifyInstance } from 'fastify';

export interface CodeOptions {
  /** The program, such as "netro". */
  command: () => Promise<string>;
  /** Put in front of the usual words, for tests. */
  args?: string[];
  env?: Record<string, string>;
  /** Milliseconds until Netro Code ends when nobody looks and nothing is worked on. */
  idle?: number;
}

const missing = 'Netro Code was not found on the computer that NetroBot runs on.';
const failed = (message: string) => new PluginFailure('failed', message);

/** On Windows, what npm installs is a script, and only the shell can start it. */
const inShell = (command: string) => process.platform === 'win32' && !/\.exe$/i.test(command);
const quoted = (command: string) => (inShell(command) ? `"${command}"` : command);

/**
 * The Code section: chats with Netro Code, which is another program. It decides what it has to ask,
 * and only the person answers. One program works on all projects, and it ends when nobody needs it,
 * because a project that is open here cannot be open in a terminal.
 */
export class Code {
  private program: Promise<Program> | undefined;
  private readonly clock: NodeJS.Timeout;
  private used = Date.now();
  private busy = 0;

  constructor(private readonly options: CodeOptions) {
    const { idle = 2 * 60_000 } = options;
    this.clock = setInterval(
      () => {
        if (this.busy > 0 || Date.now() - this.used < idle) return;
        void this.program?.then((program) => {
          if (!program.isNeeded()) return this.end();
          this.used = Date.now();
          return undefined;
        }, noted);
      },
      Math.min(idle, 15_000),
    );
    this.clock.unref();
  }

  /** The projects that the person has used with Netro Code. */
  async projects(): Promise<CodeProjects> {
    const { args = [], env } = this.options;
    const command = await this.options.command();
    return new Promise((done, failing) => {
      execFile(
        quoted(command),
        [...args, 'code', '--projects'],
        {
          ...{ cwd: tmpdir(), shell: inShell(command), windowsHide: true, timeout: 20_000 },
          env: { ...process.env, ...env },
        },
        (error, out, said) => {
          if (error) {
            // The shell of Windows only says it in words.
            const gone =
              error.code === 'ENOENT' || /not recognized|cannot find the path/i.test(said);
            if (gone) done({ installed: false, projects: [] });
            else failing(failed(said.trim() || 'Netro Code did not give its projects.'));
            return;
          }
          try {
            done({ installed: true, projects: JSON.parse(out) as CodeProject[] });
          } catch {
            failing(failed('This version of Netro Code is too old. Install the newest one.'));
          }
        },
      );
    });
  }

  chats(folder: string): Promise<CodeChat[]> {
    return this.with(folder, async ({ connection }) => {
      const { sessions } = await said(
        connection.agent.request(methods.agent.session.list, { cwd: folder }),
      );
      return sessions.map(({ sessionId, title, updatedAt }) => ({
        ...{ id: sessionId, title: title ?? '' },
        ...(updatedAt && { updatedAt }),
      }));
    });
  }

  begin(folder: string): Promise<string> {
    return this.with(folder, async (program) => (await program.begin(folder)).id);
  }

  chat(folder: string, id: string): Promise<CodeTalk> {
    return this.with(folder, (program) => program.talk(folder, id));
  }

  /** It does not end while something is asked of it. */
  private async with<T>(folder: string, work: (program: Program) => Promise<T>): Promise<T> {
    this.busy++;
    try {
      return await work(await this.open(folder));
    } finally {
      this.busy--;
      this.used = Date.now();
    }
  }

  /** How many chats wait for the person. */
  asks(): number {
    return this.running?.asks() ?? 0;
  }
  private running: Program | undefined;

  /** Stops all work. The chats stay open. */
  stopWork(): void {
    this.running?.stopWork();
  }

  async stop(): Promise<void> {
    clearInterval(this.clock);
    await this.end();
  }

  private async end(): Promise<void> {
    const program = this.program;
    this.program = this.running = undefined;
    await program?.then((one) => one.end(), noted);
  }

  private async open(folder: string): Promise<Program> {
    if (!isAbsolute(folder)) throw new PluginFailure('invalid', 'Give the whole path.');
    if (!(await stat(folder).catch(() => undefined))?.isDirectory())
      throw new PluginFailure('not_found', `There is no folder ${folder}.`);
    if (!this.program) {
      const { args = [], env = {} } = this.options;
      const opening = this.options.command().then(async (command) => {
        const program = new Program(command, args, env);
        void program.ended.finally(() => {
          if (this.program !== opening) return;
          this.program = this.running = undefined;
        });
        await program.ready();
        if (this.program === opening) this.running = program;
        return program;
      });
      this.program = opening;
      opening.catch(() => {
        if (this.program === opening) this.program = undefined;
      });
    }
    return this.program;
  }
}

const noted = () => undefined;

/** What went wrong, in the words that Netro Code has for it. */
async function said<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof PluginFailure) throw error;
    const { code, data, message } = error as { code?: number; data?: unknown; message: string };
    // The code of the protocol for "sign in first".
    if (code === -32_000)
      throw new PluginFailure(
        'unavailable',
        'Netro Code has no AI model yet. Run "netro code --setup" in a terminal once.',
      );
    if (code === -32_002) throw new PluginFailure('not_found', 'That chat is not there any more.');
    throw failed(typeof data === 'string' ? data : message);
  }
}

/** Netro Code while it runs, over the Agent Client Protocol. */
class Program {
  readonly connection: ClientConnection;
  readonly ended: Promise<void>;
  private readonly child: ChildProcess;
  private readonly talks = new Map<string, Promise<CodeTalk>>();
  private readonly open = new Map<string, CodeTalk>();
  private problem = '';

  constructor(command: string, args: string[], env: Record<string, string>) {
    const child = spawn(quoted(command), [...args, 'code', '--acp'], {
      // Each chat says which folder it is for.
      ...{ cwd: tmpdir(), shell: inShell(command), windowsHide: true },
      env: { ...process.env, ...env },
    });
    this.child = child;
    child.stderr
      .setEncoding('utf8')
      .on('data', (part: string) => (this.problem = (this.problem + part).slice(-2000)));
    child.stdin.on('error', noted);
    this.ended = new Promise((done) => {
      child.once('error', (error: NodeJS.ErrnoException) => {
        this.problem = error.code === 'ENOENT' ? missing : error.message;
        done();
      });
      child.once('close', () => done());
    });
    void this.ended.then(() => {
      for (const talk of this.open.values()) talk.over(this.why());
    });
    this.connection = client({ name: 'netrobot' })
      .onNotification(methods.client.session.update, ({ params }) =>
        this.open.get(params.sessionId)?.update(params.update),
      )
      .onRequest(
        methods.client.session.requestPermission,
        ({ params }) =>
          this.open.get(params.sessionId)?.ask(params) ?? { outcome: { outcome: 'cancelled' } },
      )
      .connect(
        ndJsonStream(
          Writable.toWeb(child.stdin),
          Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
        ),
      );
  }

  private why = () => this.problem.trim() || 'Netro Code has ended. Open the chat again.';

  /** Until it answers, or has ended before that. */
  async ready(): Promise<void> {
    const hello = this.connection.agent.request(methods.agent.initialize, {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    hello.catch(noted);
    await Promise.race([
      hello.catch(() => this.ended).then(() => undefined),
      this.ended.then(() => {
        throw this.problem === missing
          ? new PluginFailure('unavailable', missing)
          : failed(this.why());
      }),
    ]);
    if (this.child.exitCode !== null) throw failed(this.why());
  }

  async begin(folder: string): Promise<CodeTalk> {
    const { agent } = this.connection;
    const { sessionId, configOptions } = await said(
      agent.request(methods.agent.session.new, { cwd: folder, mcpServers: [] }),
    );
    const talk = new CodeTalk(sessionId, folder, this.connection);
    talk.set(configOptions ?? []);
    this.open.set(sessionId, talk);
    this.talks.set(sessionId, Promise.resolve(talk));
    return talk;
  }

  /** With all that was said before. It is asked for once, and kept up to date from then on. */
  talk(folder: string, id: string): Promise<CodeTalk> {
    let found = this.talks.get(id);
    if (!found) {
      const talk = new CodeTalk(id, folder, this.connection);
      this.open.set(id, talk);
      const request = { sessionId: id, cwd: folder, mcpServers: [] };
      found = said<LoadSessionResponse>(
        this.connection.agent.request(methods.agent.session.load, request),
      ).then((loaded) => {
        talk.set(loaded.configOptions ?? []);
        return talk;
      });
      this.talks.set(id, found);
      found.catch(() => {
        this.talks.delete(id);
        this.open.delete(id);
      });
    }
    return found;
  }

  asks = () => [...this.open.values()].filter(({ question }) => question).length;
  isNeeded = () => [...this.open.values()].some((talk) => talk.working || talk.isWatched);

  stopWork(): void {
    for (const talk of this.open.values()) talk.stop();
  }

  /** It ends by itself, after it has written down what it was doing. */
  async end(): Promise<void> {
    this.stopWork();
    this.child.stdin?.end();
    const late = setTimeout(() => this.child.kill(), 10_000);
    await this.ended;
    clearTimeout(late);
    this.connection.close();
  }
}

type Listener = (news: CodeNews) => void;

/** One chat with Netro Code, as the app shows it. */
export class CodeTalk {
  working = false;
  question: CodeQuestion | undefined;
  private readonly items: CodeItem[] = [];
  private options: CodeOption[] = [];
  private problem: string | undefined;
  private answered: ((optionId?: string) => void) | undefined;
  /** Those who look at it, and the first item that they have not seen as it is now. */
  private readonly listeners = new Map<Listener, number>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    readonly id: string,
    private readonly folder: string,
    private readonly connection: ClientConnection,
  ) {}

  get isWatched(): boolean {
    return this.listeners.size > 0;
  }

  /** Tells all there is, and then what is new, until the returned function is called. */
  watch(listener: Listener): () => void {
    this.listeners.set(listener, this.items.length);
    listener(this.news(0));
    return () => void this.listeners.delete(listener);
  }

  private news(from: number): CodeNews {
    return {
      ...{ from, items: this.items.slice(from), working: this.working, options: this.options },
      ...(this.question && { question: this.question }),
      ...(this.problem !== undefined && { problem: this.problem }),
    };
  }

  /** Words can come faster than they are worth sending. */
  private changed(from = this.items.length): void {
    for (const [listener, before] of this.listeners)
      this.listeners.set(listener, Math.min(before, from));
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      for (const [listener, first] of [...this.listeners]) {
        this.listeners.set(listener, this.items.length);
        listener(this.news(first));
      }
    }, 60);
  }

  set(options: SessionConfigOption[]): void {
    this.options = options.flatMap((option) => {
      if (option.type !== 'select') return [];
      const choices = option.options.flatMap((one) => ('options' in one ? one.options : [one]));
      return [
        {
          ...{ id: option.id, name: option.name, value: option.currentValue },
          choices: choices.map(({ value, name, description }) => ({
            ...{ value, name },
            ...(description && { about: description }),
          })),
        },
      ];
    });
    this.changed();
  }

  /** Begins with the work. What comes of it is told to those who watch. */
  send(text: string): void {
    if (this.working)
      throw new PluginFailure('unavailable', 'It is still working. Stop it first, or wait.');
    this.working = true;
    this.problem = undefined;
    this.items.push({ type: 'user', text });
    this.changed(this.items.length - 1);
    const request = { sessionId: this.id, prompt: [{ type: 'text' as const, text }] };
    said(this.connection.agent.request(methods.agent.session.prompt, request))
      // It may have ended, and then that is said already.
      .catch((error: Error) => (this.problem ??= error.message))
      .finally(() => {
        this.working = false;
        this.changed();
      });
  }

  stop(): void {
    if (!this.working) return;
    this.answered?.();
    void this.connection.agent
      .notify(methods.agent.session.cancel, { sessionId: this.id })
      .catch(noted);
  }

  answer(questionId: string, optionId: string): void {
    if (this.question?.id !== questionId)
      throw new PluginFailure('not_found', 'That was answered already.');
    if (!this.question.options.some(({ id }) => id === optionId))
      throw new PluginFailure('invalid', 'There is no such answer.');
    this.answered?.(optionId);
  }

  async choose(configId: string, value: string): Promise<void> {
    const { configOptions } = await said(
      this.connection.agent.request(methods.agent.session.setConfigOption, {
        ...{ sessionId: this.id, configId, value },
      }),
    );
    this.set(configOptions);
  }

  /** The program is gone. */
  over(why: string): void {
    this.answered?.();
    this.problem = why;
    this.working = false;
    this.changed();
  }

  ask(asked: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const { toolCall, options } = asked;
    const { text, diffs } = this.shown(toolCall.content ?? []);
    this.question = {
      ...{ id: randomUUID(), title: toolCall.title ?? 'Is this right?', diffs },
      ...(text && { text }),
      options: options.map(({ optionId, name, kind }) => ({
        ...{ id: optionId, name, yes: kind.startsWith('allow') },
      })),
    };
    this.changed();
    return new Promise((done) => {
      this.answered = (optionId) => {
        this.answered = this.question = undefined;
        this.changed();
        done({
          outcome:
            optionId === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId },
        });
      };
    });
  }

  update(update: SessionUpdate): void {
    const { sessionUpdate } = update;
    if (sessionUpdate === 'agent_message_chunk' || sessionUpdate === 'user_message_chunk') {
      if (update.content.type !== 'text') return;
      const type = sessionUpdate === 'agent_message_chunk' ? 'agent' : 'user';
      const last = this.items.at(-1);
      if (type === 'agent' && last?.type === 'agent') last.text += update.content.text;
      else this.items.push({ type, text: update.content.text });
      this.changed(this.items.length - 1);
    } else if (sessionUpdate === 'tool_call' || sessionUpdate === 'tool_call_update') {
      this.step(update);
    } else if (sessionUpdate === 'config_option_update') this.set(update.configOptions);
  }

  private step(update: {
    toolCallId: string;
    title?: string | null;
    status?: string | null;
    content?: ToolCallContent[] | null;
  }): void {
    const { toolCallId: id, title, status, content } = update;
    let at = this.items.findLastIndex((item) => item.type === 'step' && item.id === id);
    if (at < 0) {
      at = this.items.length;
      this.items.push({ type: 'step', id, title: '', state: 'doing' });
    }
    const step = this.items[at] as Extract<CodeItem, { type: 'step' }>;
    if (title) step.title = title;
    if (status)
      step.state = status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'doing';
    if (content && content.length > 0) {
      const { text, diffs } = this.shown(content);
      if (text) step.text = text;
      if (diffs.length > 0) step.diffs = diffs;
    }
    this.changed(at);
  }

  private shown(content: ToolCallContent[]): { text: string; diffs: CodeDiff[] } {
    const texts = content.flatMap((part) =>
      part.type === 'content' && part.content.type === 'text' ? [part.content.text] : [],
    );
    const diffs = content.flatMap((part) => {
      if (part.type !== 'diff') return [];
      const way = relative(this.folder, part.path);
      const path = way.startsWith('..') || isAbsolute(way) ? part.path : way.replaceAll('\\', '/');
      return [{ path, lines: difference(part.oldText ?? '', part.newText) }];
    });
    return { text: texts.join('\n'), diffs };
  }
}

/** What differs, with a few lines around it. Never less than all of it. */
function difference(before: string, after: string): string {
  const options = { context: 3, timeout: 2000 };
  const patch = createTwoFilesPatch('a', 'b', before, after, '', '', options);
  if (patch === undefined) {
    const all = (text: string, sign: string) => text.split('\n').map((line) => `${sign}${line}`);
    return [...all(before, '-'), ...all(after, '+')].join('\n');
  }
  // Without the lines that name the files.
  const at = patch.indexOf('@@');
  return at < 0 ? '' : patch.slice(at);
}

const long = { type: 'string', minLength: 1, maxLength: 100_000 };
const short = { type: 'string', minLength: 1, maxLength: 4000 };
const body = (properties: Record<string, object>) => ({
  schema: {
    body: {
      ...{ type: 'object', required: Object.keys(properties), properties },
      additionalProperties: false,
    },
  },
});
const place = {
  schema: {
    querystring: {
      ...{ type: 'object', required: ['folder'], properties: { folder: short, id: short } },
      additionalProperties: false,
    },
  },
};
type Place = { folder: string; id: string };

/** The routes it joins let only the signed-in owner in. */
export function codeRoutes(
  routes: FastifyInstance,
  code: Code,
  core: () => NetroBot,
  me: () => Scope,
) {
  /** An open page would keep NetroBot from closing. */
  const ends = new Set<() => void>();
  routes.addHook('preClose', async () => ends.forEach((end) => end()));

  routes.get('/api/code/projects', () => code.projects());
  routes.get<{ Querystring: Place }>('/api/code/chats', place, (request) =>
    code.chats(request.query.folder),
  );
  routes.post<{ Body: Place }>('/api/code/chats', body({ folder: short }), async (request) => ({
    id: await code.begin(request.body.folder),
  }));
  routes.get<{ Querystring: Place }>('/api/code/events', place, async (request, reply) => {
    const { folder, id } = request.query;
    const talk = await code.chat(folder, id);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    const leave = talk.watch((news) => reply.raw.write(`data: ${JSON.stringify(news)}\n\n`));
    const end = () => reply.raw.end();
    ends.add(end);
    reply.raw.once('close', () => {
      ends.delete(end);
      leave();
    });
  });
  routes.post<{ Body: Place & { text: string } }>(
    '/api/code/messages',
    body({ folder: short, id: short, text: long }),
    async (request) => {
      const { folder, id, text } = request.body;
      if (core().isPaused(me()))
        throw new PluginFailure('unavailable', 'Everything is paused. Press Resume first.');
      (await code.chat(folder, id)).send(text);
      return {};
    },
  );
  routes.post<{ Body: Place & { questionId: string; optionId: string } }>(
    '/api/code/answers',
    body({ folder: short, id: short, questionId: short, optionId: short }),
    async (request) => {
      const { folder, id, questionId, optionId } = request.body;
      (await code.chat(folder, id)).answer(questionId, optionId);
      return {};
    },
  );
  routes.post<{ Body: Place }>(
    '/api/code/stop',
    body({ folder: short, id: short }),
    async (request) => {
      (await code.chat(request.body.folder, request.body.id)).stop();
      return {};
    },
  );
  routes.post<{ Body: Place & { option: string; value: string } }>(
    '/api/code/options',
    body({ folder: short, id: short, option: short, value: short }),
    async (request) => {
      const { folder, id, option, value } = request.body;
      await (await code.chat(folder, id)).choose(option, value);
      return {};
    },
  );
}
