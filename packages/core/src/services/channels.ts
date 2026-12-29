import {
  type Channel,
  type Id,
  type Incoming,
  type Job,
  PluginFailure,
  type Scope,
  toFailure,
} from '@netrobot/contracts';
import type { Sender } from '@netrobot/contracts/api';
import type { NetroBotDatabase } from '../netrobot-data/database.js';
import type { Log } from '../data/log.js';
import type { NetroBotTables } from '../netrobot-data/tables.js';
import type { Plugins } from '../plugins.js';
import type { CoreChats } from './chats.js';
import type { EventHub } from './events.js';
import type { Gate } from './gate.js';
import type { Jobs } from './jobs.js';
import type { Rules } from './rules.js';
import type { Scopes } from './scopes.js';

export interface ChannelsOptions {
  db: NetroBotDatabase;
  scopes: Scopes;
  chats: CoreChats;
  events: EventHub;
  log: Log;
  jobs: Jobs;
  gate: () => Gate;
  rules: () => Rules;
  plugins: () => Plugins;
  owner: () => Scope;
}

type Row = NetroBotTables['senders'];

/** Strangers cannot fill the list without end. */
const mostWaiting = 20;

const help = [
  'Send a message to talk to your agent.',
  '/agents lists your agents',
  '/use and a number talks to another one',
  '/chats lists your chats',
  '/open and a number carries one on',
  '/new starts a new chat',
].join('\n');

/**
 * Carries messages between channels, such as Telegram, and agents. Only people the owner
 * let in reach an agent, and only the owner's own account answers approvals.
 */
export class Channels {
  private readonly listening = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(private readonly options: ChannelsOptions) {
    options.events.on('core', 'job.finished', (scope, { jobId }) => this.finished(scope, jobId));
    options.events.on('core', 'approval.requested', (scope, { approvalId }) =>
      this.ask(scope, approvalId),
    );
  }

  /** Starts to listen to each channel that is on and not listened to yet. */
  watch(): void {
    if (this.stopped) return;
    for (const { package: item, slot } of this.options.plugins().live()) {
      const { id, type } = item.manifest;
      if (type !== 'channels' || this.listening.has(slot)) continue;
      const done = this.listen(id)
        .catch((error: unknown) => {
          this.options.log('warn', 'core', `Stopped listening to ${id}`, {
            problem: toFailure(error).message,
          });
        })
        .finally(() => this.listening.delete(slot));
      this.listening.set(slot, done);
    }
  }

  /** Call before the plugins stop, and `ended` after. */
  stop(): void {
    this.stopped = true;
  }

  /** A channel that does not end when it is stopped is not waited for. */
  async ended(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise((done) => (timer = setTimeout(done, 2000)));
    await Promise.race([Promise.all(this.listening.values()), late]);
    clearTimeout(timer);
  }

  async senders(scope: Scope): Promise<Sender[]> {
    const workspaceId = this.person(scope);
    const rows = await this.options.db
      .selectFrom('senders')
      .select(['channelId', 'senderId', 'name', 'state'])
      .where('workspaceId', '=', workspaceId)
      .orderBy('name')
      .execute();
    return rows;
  }

  /** Lets someone in, blocks them, or marks them as the owner. Without a state, forgets them. */
  async setSender(
    scope: Scope,
    channelId: string,
    senderId: Id,
    state?: 'allowed' | 'blocked' | 'owner',
  ): Promise<void> {
    const workspaceId = this.person(scope);
    const where = { workspaceId, channelId, senderId };
    const { db } = this.options;
    if (!state) {
      await db
        .deleteFrom('senders')
        .where((is) => is.and(where))
        .execute();
      return;
    }
    const row = await this.row(where);
    if (!row) throw new PluginFailure('not_found', 'That person has not written to NetroBot.');
    const wasWaiting = row.state === 'waiting';
    if (state === 'owner') {
      // One account of each channel is the owner's.
      await db
        .updateTable('senders')
        .set({ state: 'allowed' })
        .where((is) => is.and({ workspaceId, channelId, state: 'owner' as const }))
        .execute();
    }
    await this.update(row, { state });
    if (state !== 'blocked' && wasWaiting) {
      await this.say(row, `You are in.\n\n${help}`, `welcome/${senderId}/${state}`);
    }
  }

  private async listen(channelId: string): Promise<void> {
    const scope = this.options.scopes.make({ workspaceId: 'home' });
    const channel = await this.options.plugins().use('channels', channelId);
    for await (const message of channel.incoming(scope)) {
      if (this.stopped) return;
      await this.handle(scope, channel, channelId, message).catch((error: unknown) => {
        this.options.log('error', 'core', 'Could not handle a message', {
          problem: toFailure(error).message,
        });
      });
    }
  }

  private async handle(scope: Scope, channel: Channel, channelId: string, message: Incoming) {
    const { senderId, chatId: externalId } = message;
    const { workspaceId } = this.options.scopes.check(scope);
    let row = await this.row({ workspaceId, channelId, senderId });
    if (!row) {
      const waiting = await this.options.db
        .selectFrom('senders')
        .select('senderId')
        .where((is) => is.and({ workspaceId, channelId, state: 'waiting' as const }))
        .execute();
      if (waiting.length >= mostWaiting) return;
      row = {
        workspaceId,
        channelId,
        senderId,
        name: message.senderName.slice(0, 80),
        state: 'waiting',
        externalId,
        agentId: null,
        chatId: null,
      };
      await this.options.db.insertInto('senders').values(row).execute();
      await this.say(
        row,
        'I do not know you yet. The owner can let you in under Plugins, in NetroBot.',
        `stranger/${senderId}/${message.at}`,
      );
      return;
    }
    if (row.state === 'blocked' || row.state === 'waiting') return;
    const key = `${senderId}/${message.at}/${message.text.slice(0, 40)}`;
    if (message.answer) return this.answer(row, message.answer, key);

    const owner = this.options.owner();
    const reply = (text: string) => this.say(row, text, `reply/${key}/${text.slice(0, 20)}`);
    const [command = '', number = ''] = message.text.trim().split(/\s+/);
    const agents = await (await this.options.plugins().use('agents')).list(owner);
    const agent = agents.find(({ id }) => id === row.agentId) ?? agents[0];
    if (!agent) return reply('There is no agent yet. Make one in NetroBot.');
    if (command === '/start' || command === '/help') return reply(help);
    if (command === '/agents') {
      return reply(
        agents
          .map(({ id, name }, at) => `${at + 1}. ${name}${id === agent.id ? ' (now)' : ''}`)
          .join('\n'),
      );
    }
    if (command === '/use') {
      const chosen = agents[Number(number) - 1];
      if (!chosen) return reply('Send /agents to see the numbers.');
      await this.update(row, { agentId: chosen.id, chatId: null });
      return reply(`You are talking to ${chosen.name}.`);
    }
    if (command === '/new') {
      await this.update(row, { chatId: null });
      return reply('A new chat.');
    }
    if (command === '/chats' || command === '/open') {
      // Only the owner sees what was said before.
      if (row.state !== 'owner') return reply('Only the owner can do that.');
      const { items } = await this.options.chats.list(owner, agent.id);
      const recent = items.slice(0, 10);
      if (command === '/chats') {
        const lines = recent.map(({ title }, at) => `${at + 1}. ${title}`);
        return reply(lines.join('\n') || 'No chats yet.');
      }
      const chosen = recent[Number(number) - 1];
      if (!chosen) return reply('Send /chats to see the numbers.');
      await this.update(row, { agentId: agent.id, chatId: chosen.id });
      return reply(`Carrying on "${chosen.title}".`);
    }

    const files: Id[] = [];
    for (const attachment of message.attachments ?? []) {
      const id = await channel.file(scope, attachment);
      if (id !== undefined) files.push(id);
      else await reply('That file is too large, so it was left out.');
    }
    const kept = row.chatId ? await this.options.chats.get(owner, row.chatId) : undefined;
    const chatId = kept?.agentId === agent.id ? kept.id : undefined;
    try {
      const job = await this.options.jobs.send(owner, {
        agentId: agent.id,
        ...(chatId && { chatId }),
        text: message.text || 'Look at this file.',
        ...(files.length > 0 && { files }),
        from: { type: 'channel', id: `${channelId}/${senderId}` },
      });
      await this.update(row, { agentId: agent.id, chatId: job.chatId });
    } catch (error) {
      await reply(toFailure(error).message);
    }
  }

  private async answer(row: Row, answer: NonNullable<Incoming['answer']>, key: string) {
    if (row.state !== 'owner') {
      return this.say(row, 'Only the owner can answer that.', `answer/${key}`);
    }
    const word = answer.allow ? 'allow' : 'deny';
    try {
      await this.options.rules().answer(this.options.owner(), answer.approvalId, word);
      await this.say(row, answer.allow ? 'Allowed.' : 'Denied.', `answer/${answer.approvalId}`);
    } catch {
      await this.say(row, 'That was answered already.', `late/${answer.approvalId}/${key}`);
    }
  }

  /** Sends the owner everything about what waits, so it can be read before it is allowed. */
  private async ask(scope: Scope, approvalId: Id): Promise<void> {
    const { workspaceId } = this.options.scopes.check(scope);
    const owners = await this.options.db
      .selectFrom('senders')
      .selectAll()
      .where((is) => is.and({ workspaceId, state: 'owner' as const }))
      .execute();
    if (owners.length === 0) return;
    const owner = this.options.owner();
    const waiting = await this.options.gate().waiting(owner);
    const found = waiting.find((item) => item.approvalId === approvalId);
    if (!found) return;
    const agents = await (await this.options.plugins().use('agents')).list(owner);
    const who = agents.find(({ id }) => id === found.agentId)?.name ?? 'NetroBot';
    const { summary, details } = found.action;
    const text = `${who} is asking to: ${summary}\n\n${readable(details)}`.trim();
    for (const row of owners) await this.say(row, text, `ask/${approvalId}`, approvalId);
  }

  /** Sends what the agent wrote back to where it was asked from. */
  private async finished(scope: Scope, jobId: Id): Promise<void> {
    const { workspaceId } = this.options.scopes.check(scope);
    const job = await this.options.db
      .selectFrom('jobs')
      .select(['chatId', 'fromType', 'fromId'])
      .where((is) => is.and({ workspaceId, id: jobId }))
      .executeTakeFirst();
    if (!job || (job.fromType as Job['from']['type']) !== 'channel') return;
    const [channelId = '', senderId = ''] = job.fromId.split('/');
    const row = await this.row({ workspaceId, channelId, senderId });
    if (!row || row.state === 'blocked') return;
    const owner = this.options.owner();
    let after: string | undefined;
    let said = false;
    do {
      const page = await this.options.chats.messages(owner, job.chatId, after);
      for (const message of page.items) {
        if (message.jobId !== jobId || message.from !== 'agent') continue;
        said = true;
        await this.say(row, message.text, `message/${message.id}`, undefined, message.files);
      }
      after = page.next;
    } while (after !== undefined);
    if (!said) await this.say(row, 'That did not work. See NetroBot for why.', `failed/${jobId}`);
  }

  private async say(row: Row, text: string, key: string, approvalId?: Id, files?: Id[]) {
    const channel = await this.options.plugins().use('channels', row.channelId);
    const scope = this.options.scopes.make({ workspaceId: row.workspaceId });
    await channel.send(
      scope,
      row.externalId,
      { text, ...(approvalId !== undefined && { approvalId }), ...(files && { files }) },
      key,
    );
  }

  private row(where: Pick<Row, 'workspaceId' | 'channelId' | 'senderId'>) {
    return this.options.db
      .selectFrom('senders')
      .selectAll()
      .where((is) => is.and(where))
      .executeTakeFirst();
  }

  private async update(row: Row, change: Partial<Row>): Promise<void> {
    const { workspaceId, channelId, senderId } = row;
    Object.assign(row, change);
    await this.options.db
      .updateTable('senders')
      .set(change)
      .where((is) => is.and({ workspaceId, channelId, senderId }))
      .execute();
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can say who may talk to NetroBot.');
    }
    return workspaceId;
  }
}

/** Every field in full, such as the whole text of an email. */
function readable(details: unknown): string {
  if (details === null || details === undefined) return '';
  if (typeof details !== 'object') return String(details);
  return Object.entries(details)
    .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join('\n');
}
