import {
  type ChatFile,
  type Gateways,
  type Id,
  type Json,
  PluginFailure,
  type Scope,
  type ToolCall,
  type ToolInfo,
} from '@netrobot/contracts';
import type { ActivityLog } from '../data/activity.js';
import type { Database } from '../data/database.js';
import type { PluginFiles } from './files.js';
import type { Scopes } from './scopes.js';

export interface ChatFilesOptions {
  db: Database;
  scopes: Scopes;
  files: PluginFiles;
  activity: ActivityLog;
}

const write = 'write_file';
const read = 'read_file';
const longest = 500_000;
const pageLength = 40_000;

/** Kinds of text a person can read in the chat, and what each is saved as. */
const types: Record<string, string> = {
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
};
const plain =
  /^(md|markdown|txt|csv|tsv|json|ya?ml|toml|xml|html|css|jsx?|tsx?|mjs|py|sh|ps1|sql|java|go|rs|rb|php|c|h|cpp|cs|kt|swift|ics|log)$/;

const text = (description: string) => ({ type: 'string', description });
const invalid = (message: string) => new PluginFailure('invalid', message);

const tools = (names: string[]): ToolInfo[] => [
  {
    name: write,
    description:
      'Writes a text file that the user sees beside this chat, and can download. Use it when they ask for a file or a document, or for something long that they will keep, such as a plan, a report or a letter. Use the same name again to change a file, which keeps the earlier version. Do not repeat the file in your reply.',
    input: {
      type: 'object',
      properties: {
        name: text('A short name with its ending, such as "plan.md". Use .md for documents.'),
        text: text('Everything in the file.'),
      },
      required: ['name', 'text'],
    },
    effect: 'draft',
  },
  ...(names.length > 0
    ? [
        {
          name: read,
          description: `Reads the newest version of a file that was written in this chat. Read one before you change it. There are: ${names.join(', ')}.`,
          input: {
            type: 'object',
            properties: {
              name: text('Its name.'),
              from: { type: 'integer', description: 'Where to start, from "next".' },
            },
            required: ['name'],
          },
          effect: 'read' as const,
        },
      ]
    : []),
];

/**
 * The files that agents write in a chat. The core offers the tools itself, so they work with every
 * framework, and an agent only ever reaches the files of the chat it is working in.
 */
export class ChatFiles {
  constructor(private readonly options: ChatFilesOptions) {}

  /** An agent's own gateways, with these tools beside them. */
  beside(gateways: Gateways): Gateways {
    return {
      ...gateways,
      toolsFor: async (scope) => {
        const others = await gateways.toolsFor(scope);
        const job = await this.job(scope);
        if (!job) return others;
        const files = await this.newest(scope.workspaceId, job.chatId);
        return [
          ...tools(files.map(({ name }) => name)),
          ...others.filter(({ name }) => name !== write && name !== read),
        ];
      },
      call: async (scope, call) => {
        if (call.tool !== write && call.tool !== read) return gateways.call(scope, call);
        const job = await this.job(scope);
        return job ? this.call(scope, job, call) : gateways.call(scope, call);
      },
    };
  }

  /** Those that agents wrote in a chat, and those the person attached, oldest first. */
  async inChat(scope: Scope, chatId: Id): Promise<ChatFile[]> {
    const { workspaceId } = this.options.scopes.check(scope);
    const written = await this.written(workspaceId, chatId);
    const messages = await this.options.db
      .selectFrom('messages')
      .select('files')
      .where((is) => is.and({ workspaceId, chatId }))
      .where('files', 'is not', null)
      .execute();
    const ids = messages.flatMap(({ files }) => JSON.parse(files!) as Id[]);
    const attached = await Promise.all(ids.map((id) => this.options.files.info(scope, id)));
    return [...attached.filter((file) => file !== undefined), ...written];
  }

  /** The file that one tool call wrote. */
  async byCall(workspaceId: Id, callId: Id): Promise<ChatFile | undefined> {
    const [file] = await this.rows(workspaceId).where('callId', '=', callId).execute();
    return file;
  }

  /** A chat takes the files written in it along when it is deleted. */
  async forget(scope: Scope, chatId: Id): Promise<void> {
    const { workspaceId } = this.options.scopes.check(scope);
    for (const { id } of await this.written(workspaceId, chatId)) {
      await this.options.files.delete(scope, id);
    }
    await this.options.db
      .deleteFrom('chatFiles')
      .where((is) => is.and({ workspaceId, chatId }))
      .execute();
  }

  private rows(workspaceId: Id) {
    return this.options.db
      .selectFrom('chatFiles')
      .innerJoin('files', 'files.id', 'chatFiles.fileId')
      .select([
        'files.id',
        'files.name',
        'files.type',
        'files.bytes',
        'files.madeBy',
        'files.at',
        'chatFiles.version',
        'chatFiles.jobId',
      ])
      .where('chatFiles.workspaceId', '=', workspaceId)
      .orderBy('files.at')
      .orderBy('chatFiles.version');
  }

  private written = (workspaceId: Id, chatId: Id): Promise<ChatFile[]> =>
    this.rows(workspaceId).where('chatFiles.chatId', '=', chatId).execute();

  private async newest(workspaceId: Id, chatId: Id): Promise<ChatFile[]> {
    const all = await this.written(workspaceId, chatId);
    return [...new Map(all.map((file) => [file.name.toLowerCase(), file])).values()];
  }

  /**
   * The job a scope is for, if its chat is one the person reads here. On a channel, and in work
   * passed on by another agent, nobody would see the file.
   */
  private async job(scope: Scope) {
    const { workspaceId, jobId } = this.options.scopes.check(scope);
    if (jobId === undefined) return undefined;
    const job = await this.options.db
      .selectFrom('jobs')
      .select(['id', 'agentId', 'chatId', 'fromType'])
      .where((is) => is.and({ workspaceId, id: jobId }))
      .executeTakeFirst();
    return job && (job.fromType === 'person' || job.fromType === 'schedule') ? job : undefined;
  }

  private async call(
    scope: Scope,
    { id: jobId, agentId, chatId }: { id: Id; agentId: Id; chatId: Id },
    { id: callId, tool, input }: ToolCall,
  ): Promise<Json> {
    const { workspaceId } = scope;
    const given = (typeof input === 'object' && input !== null ? input : {}) as Record<
      string,
      unknown
    >;
    if (typeof given['name'] !== 'string' || given['name'].trim() === '') {
      throw invalid('Give "name".');
    }
    // Only a name, never a place on the disk.
    let name = given['name']
      .trim()
      .split(/[\\/]/)
      .at(-1)!
      .replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, '')
      .slice(-100);
    const files = await this.newest(workspaceId, chatId);
    const before = files.find((file) => file.name.toLowerCase() === name.toLowerCase());

    if (tool === read) {
      if (!before) {
        const names = files.map((file) => file.name).join(', ') || 'none';
        throw new PluginFailure('not_found', `There is no such file. There are: ${names}.`);
      }
      const all = await this.content(scope, before.id);
      const from = Math.max(0, Math.trunc(Number(given['from'] ?? 0)) || 0);
      const end = from + pageLength;
      return { text: all.slice(from, end), ...(end < all.length && { next: end }) };
    }

    const content = given['text'];
    if (typeof content !== 'string' || content === '') throw invalid('Give "text".');
    if (content.length > longest) {
      throw invalid(`Use at most ${longest} characters, or write several files.`);
    }
    const done = await this.byCall(workspaceId, callId);
    if (done) return { written: done.name, version: done.version! };
    if (!/\.[^.]+$/.test(name)) name += '.md';
    const ending = name.split('.').at(-1)!.toLowerCase();
    if (!plain.test(ending) || name.startsWith('.')) {
      throw invalid('Only text files can be written, such as .md, .txt, .csv, .json or .html.');
    }
    // One that differs only in capitals is the same file.
    if (before) name = before.name;
    async function* bytes() {
      yield Buffer.from(content as string);
    }
    const file = await this.options.files.save(
      scope,
      { name, type: types[ending] ?? 'text/plain' },
      bytes(),
    );
    const { version } = await this.options.db
      .insertInto('chatFiles')
      .values((is) => ({
        workspaceId,
        fileId: file.id,
        chatId,
        jobId,
        callId,
        name,
        // Counted while it is added, as an agent can write two at once.
        version: is
          .selectFrom('chatFiles')
          .select((all) => all(all.fn.countAll<number>(), '+', 1).as('version'))
          .where((all) => all.and({ workspaceId, chatId, name })),
      }))
      .returning('version')
      .executeTakeFirstOrThrow();
    await this.options.activity.add(scope, {
      by: { type: 'agent', id: agentId },
      chatId,
      jobId,
      action: 'file.written',
      summary: version === 1 ? `Wrote "${name}"` : `Changed "${name}"`,
      result: 'done',
      decidedBy: 'default',
    });
    return { written: name, version };
  }

  private async content(scope: Scope, id: Id): Promise<string> {
    const parts = await Array.fromAsync(this.options.files.read(scope, id));
    return Buffer.concat(parts).toString('utf8');
  }
}
