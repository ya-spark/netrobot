import { randomUUID } from 'node:crypto';
import {
  type Id,
  isPluginError,
  type Job,
  type JobEvent,
  type JobStatus,
  PluginFailure,
  type Framework,
  type Scope,
  toFailure,
} from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import type { Log } from '../data/log.js';
import type { Tables } from '../data/tables.js';
import type { CoreChats } from './chats.js';
import type { EventHub } from './events.js';
import type { Pause } from './pause.js';
import type { Scopes } from './scopes.js';
import type { Trails } from './trails.js';

export interface JobsOptions {
  db: Database;
  scopes: Scopes;
  chats: CoreChats;
  events: EventHub;
  pause: Pause;
  log: Log;
  trails: Trails;
  /** Told that a person let a job go on, so that it may spend as much again. */
  goOn: (workspaceId: Id, jobId: Id) => Promise<void>;
  framework: () => Promise<Framework>;
}

export interface Request {
  agentId: Id;
  /** Without one, a new chat is started. */
  chatId?: Id;
  text: string;
  files?: Id[];
  /** Who asked, if not the person themselves. */
  from?: Job['from'];
}

type Row = Tables['jobs'];

/**
 * Hands work to the framework, and sees that it is carried on: after a restart, after a person
 * answers, and after "Pause everything". The framework does the work.
 */
export class Jobs {
  constructor(private readonly options: JobsOptions) {
    options.events.on('core', 'approval.answered', (scope, data) => this.answered(scope, [data]));
    options.events.on('core', 'job.finished', async (scope, { jobId, status }) => {
      // A failed job can still be tried again.
      if (status !== 'failed') await this.mark(scope.workspaceId, jobId, 'ended');
      if (status === 'done') await this.replaceAnswers(scope, jobId);
    });
  }

  /** Adds the message to the chat, and has the agent answer it. */
  async send(scope: Scope, request: Request): Promise<Job> {
    const { workspaceId, userId } = this.person(scope);
    this.refuseIfPaused(workspaceId);
    const { agentId, text, files } = request;
    const chatId =
      request.chatId ??
      (await this.options.chats.create(scope, { agentId, title: text.slice(0, 60) })).id;
    const id = randomUUID();
    const { id: messageId } = await this.options.chats.add(
      scope,
      { chatId, from: 'user', text, ...(files && { files }) },
      `job:${id}`,
    );
    const from = request.from ?? { type: 'person', id: userId };
    return this.begin(workspaceId, { id, agentId, chatId, messageId, from });
  }

  /**
   * Answers the last message of a chat again. The answer there was stays until the new one is
   * complete, so that nothing is lost if it fails.
   */
  async again(scope: Scope, jobId: Id): Promise<Job> {
    const { userId } = this.person(scope);
    const { workspaceId, job: before } = await this.find(scope, jobId);
    this.refuseIfPaused(workspaceId);
    const last = await this.options.db
      .selectFrom('messages')
      .select('jobId')
      .where((is) => is.and({ workspaceId, chatId: before.chatId }))
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst();
    const busy = await this.inChat(scope, before.chatId);
    if (last?.jobId !== jobId || busy.length > 0) {
      throw new PluginFailure('invalid', 'Only the last answer can be given again.');
    }
    return this.begin(workspaceId, {
      ...before,
      id: randomUUID(),
      from: { type: 'person', id: userId },
    });
  }

  private async begin(workspaceId: Id, job: Job): Promise<Job> {
    const { id, agentId, chatId, messageId, from } = job;
    await this.options.db
      .insertInto('jobs')
      .values({
        workspaceId,
        id,
        agentId,
        chatId,
        messageId,
        fromType: from.type,
        fromId: from.id,
        state: 'open',
        at: new Date().toISOString(),
      })
      .execute();
    await this.work(workspaceId, job);
    return job;
  }

  /** Has the framework work on a job, and keeps what it does. */
  private async work(workspaceId: Id, job: Job): Promise<void> {
    const own = this.scopeOf(workspaceId, job);
    await (await this.options.framework()).start(own, job);
    this.options.trails.follow(own, job);
  }

  /** Once a message has a new answer, the ones before it go. */
  private async replaceAnswers(scope: Scope, jobId: Id): Promise<void> {
    const { workspaceId } = scope;
    const jobs = this.options.db.selectFrom('jobs').where('workspaceId', '=', workspaceId);
    const job = await jobs
      .select(['chatId', 'messageId'])
      .where('id', '=', jobId)
      .executeTakeFirst();
    if (!job) return;
    const others = await jobs
      .select('id')
      .where((is) => is.and({ chatId: job.chatId, messageId: job.messageId }))
      .where('id', '!=', jobId)
      .execute();
    await this.options.chats.dropAnswers(
      scope,
      job.chatId,
      others.map(({ id }) => id),
    );
  }

  /** Changes what a running job is to do. */
  async redirect(scope: Scope, jobId: Id, text: string): Promise<void> {
    const { workspaceId, job, own } = await this.find(scope, jobId);
    this.refuseIfPaused(workspaceId);
    const message = await this.options.chats.add(
      own,
      { chatId: job.chatId, from: 'user', text },
      `redirect:${randomUUID()}`,
    );
    await this.options.db
      .updateTable('jobs')
      .set({ messageId: message.id })
      .where((is) => is.and({ workspaceId, id: jobId }))
      .execute();
    await (await this.options.framework()).redirect(own, jobId, message.id);
    this.options.trails.turned(jobId);
    this.options.trails.follow(own, job);
  }

  /** What was done so far, and then each step as it is taken. */
  async watch(scope: Scope, jobId: Id): Promise<AsyncIterable<JobEvent>> {
    const { job, own } = await this.find(scope, jobId);
    return this.options.trails.watch(own, job);
  }

  async status(scope: Scope, jobId: Id): Promise<JobStatus> {
    const { own } = await this.find(scope, jobId);
    return (await this.options.framework()).status(own, jobId);
  }

  /** The jobs of a chat that are not finished, oldest first. */
  async inChat(scope: Scope, chatId: Id): Promise<{ job: Job; status: JobStatus }[]> {
    const { workspaceId } = this.person(scope);
    const rows = await this.rows(workspaceId);
    const framework = await this.options.framework();
    const found: { job: Job; status: JobStatus }[] = [];
    for (const row of rows.filter((item) => item.chatId === chatId)) {
      const own = this.scopeOf(workspaceId, job(row));
      const status = await framework.status(own, row.id).catch(() => undefined);
      if (status && status !== 'done' && status !== 'stopped') {
        found.push({ job: job(row), status });
      }
    }
    return found;
  }

  /** "Try again", for a job that failed. It carries on from where it got to. */
  async retry(scope: Scope, jobId: Id, by: 'person' | 'schedule' = 'person'): Promise<void> {
    const { workspaceId, job } = await this.find(scope, jobId);
    this.refuseIfPaused(workspaceId);
    if (by === 'person') await this.options.goOn(workspaceId, jobId);
    await this.work(workspaceId, job);
  }

  async pause(scope: Scope, jobId: Id): Promise<void> {
    const { own } = await this.find(scope, jobId);
    await (await this.options.framework()).pause(own, jobId);
  }

  async resume(scope: Scope, jobId: Id): Promise<void> {
    const { workspaceId, job, own } = await this.find(scope, jobId);
    this.refuseIfPaused(workspaceId);
    await this.options.goOn(workspaceId, jobId);
    await (await this.options.framework()).resume(own, jobId);
    this.options.trails.follow(own, job);
  }

  async stop(scope: Scope, jobId: Id): Promise<void> {
    const { workspaceId, own } = await this.find(scope, jobId);
    await (await this.options.framework()).stop(own, jobId);
    await this.mark(workspaceId, jobId, 'ended');
  }

  /** Holds every job, or lets those it held go on. */
  async hold(workspaceId: Id, held: boolean): Promise<void> {
    for (const row of await this.rows(workspaceId, held ? 'open' : 'paused')) {
      await this.each(row, async (framework, own) => {
        const status = await framework.status(own, row.id);
        if (held && (status === 'running' || status === 'queued')) {
          await this.mark(workspaceId, row.id, 'paused');
          await framework.pause(own, row.id);
        } else if (!held) {
          await this.mark(workspaceId, row.id, 'open');
          await framework.resume(own, row.id);
          this.options.trails.follow(own, job(row));
        }
      });
    }
  }

  /** Carries on with what the product was doing when it stopped. */
  async carryOn(): Promise<void> {
    for (const row of await this.rows()) {
      if (this.options.pause.isOn(row.workspaceId)) continue;
      await this.each(row, async (framework, own) => {
        const status = await framework.status(own, row.id).catch((error: unknown) => {
          // The framework had not saved it yet.
          if (isPluginError(error) && error.code === 'not_found') return 'queued' as const;
          throw error;
        });
        if (status === 'queued' || status === 'running') {
          await framework.start(own, job(row));
          this.options.trails.follow(own, job(row));
        } else if (status === 'done' || status === 'stopped') {
          await this.mark(row.workspaceId, row.id, 'ended');
        } else if (status === 'waiting') {
          await this.answered(own, await this.answers(row));
        }
      });
    }
  }

  /** Passes a person's answers on to the job that waits for them. */
  private async answered(
    scope: Scope,
    answers: { approvalId: Id; answer: 'allow' | 'deny' }[],
  ): Promise<void> {
    const { workspaceId } = this.options.scopes.check(scope);
    for (const answer of answers) {
      const row = await this.options.db
        .selectFrom('jobs')
        .innerJoin('calls', (join) =>
          join
            .onRef('calls.jobId', '=', 'jobs.id')
            .onRef('calls.workspaceId', '=', 'jobs.workspaceId'),
        )
        .selectAll('jobs')
        .where('jobs.workspaceId', '=', workspaceId)
        .where('calls.approvalId', '=', answer.approvalId)
        .executeTakeFirst();
      if (!row) continue;
      const framework = await this.options.framework();
      const own = this.scopeOf(workspaceId, job(row));
      await framework.continue(own, row.id, [answer]);
      this.options.trails.follow(own, job(row));
    }
  }

  /** What was answered for a job that may not have heard. */
  private async answers({ workspaceId, id }: Row) {
    const calls = await this.options.db
      .selectFrom('calls')
      .select(['approvalId', 'state'])
      .where((is) => is.and({ workspaceId, jobId: id }))
      .where('state', 'in', ['allowed', 'denied'])
      .where('approvalId', 'is not', null)
      .execute();
    return calls.map(({ approvalId, state }) => ({
      approvalId: approvalId!,
      answer: state === 'allowed' ? ('allow' as const) : ('deny' as const),
    }));
  }

  /** One job that cannot be carried on must not hold up the others. */
  private async each(row: Row, work: (framework: Framework, own: Scope) => Promise<void>) {
    try {
      await work(await this.options.framework(), this.scopeOf(row.workspaceId, job(row)));
    } catch (error) {
      this.options.log('error', 'core', 'Could not carry on with a job', {
        jobId: row.id,
        problem: toFailure(error).message,
      });
    }
  }

  /** The scope a job works in. It is the agent's, and can answer nothing for the person. */
  private scopeOf(workspaceId: Id, { id, agentId }: Job): Scope {
    return this.options.scopes.make({ workspaceId, agentId, jobId: id });
  }

  private person(scope: Scope): { workspaceId: Id; userId: Id } {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) throw new PluginFailure('not_allowed', 'A person must ask for this.');
    return { workspaceId, userId };
  }

  private async find(scope: Scope, jobId: Id) {
    const { workspaceId } = this.person(scope);
    const row = await this.options.db
      .selectFrom('jobs')
      .selectAll()
      .where((is) => is.and({ workspaceId, id: jobId }))
      .executeTakeFirst();
    if (!row) throw new PluginFailure('not_found', 'That job does not exist.');
    const found = job(row);
    return { workspaceId, job: found, own: this.scopeOf(workspaceId, found) };
  }

  private refuseIfPaused(workspaceId: Id) {
    if (this.options.pause.isOn(workspaceId)) {
      throw new PluginFailure('unavailable', 'Everything is paused.', { retry: true });
    }
  }

  private async mark(workspaceId: Id, id: Id, state: Row['state']) {
    await this.options.db
      .updateTable('jobs')
      .set({ state })
      .where((is) => is.and({ workspaceId, id }))
      .execute();
  }

  private rows(workspaceId?: Id, state?: Row['state']): Promise<Row[]> {
    let query = this.options.db.selectFrom('jobs').selectAll().orderBy('at');
    if (workspaceId !== undefined) query = query.where('workspaceId', '=', workspaceId);
    query = state ? query.where('state', '=', state) : query.where('state', '!=', 'ended');
    return query.execute();
  }
}

function job({ id, agentId, chatId, messageId, fromType, fromId }: Row): Job {
  return { id, agentId, chatId, messageId, from: { type: fromType, id: fromId } };
}
