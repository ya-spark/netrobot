import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  ChatFile,
  Id,
  Job,
  JobEvent,
  JobStatus,
  Json,
  Framework,
  Scope,
  Step,
  Trail,
  TrailStep,
} from '@netrobot/contracts';
import { toFailure } from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import type { Log } from '../data/log.js';

export interface TrailsOptions {
  db: Database;
  log: Log;
  framework: () => Promise<Framework>;
  /** Takes out passwords and keys. */
  clean: (text: string) => string;
  /** The file that a tool call wrote. */
  fileOf: (workspaceId: Id, callId: Id) => Promise<ChatFile | undefined>;
}

/** What a tool was used on, in the order they say most about it. */
const telling = [
  ...['query', 'words', 'url', 'file', 'name', 'title', 'agent', 'schedule', 'plugin'],
  ...['subject', 'to', 'text', 'task'],
];
const longestAbout = 120;

interface Live {
  workspaceId: Id;
  job: Job;
  steps: TrailStep[];
  /** The answer so far. */
  text: string;
  /** Work before this stretch, and when this stretch began. */
  before: number;
  since: number;
  /** When the answer began, for as long as nothing else follows it. */
  answering: number | undefined;
  /** Set when there is more to follow, although the framework said that this stretch ended. */
  more: boolean;
  tell: Set<(event?: JobEvent) => void>;
}

/**
 * Keeps what each job did on the way to its answer, to be shown with it. It follows the framework
 * itself, so that nothing is lost when no browser is open, or when one is opened halfway.
 */
export class Trails {
  private readonly live = new Map<Id, Live>();
  /** When the last job of each chat ended, because the next one waits for that. */
  private readonly ended = new Map<Id, number>();
  private stopped = false;

  constructor(private readonly options: TrailsOptions) {}

  /** Called whenever the framework was told to work on a job. */
  follow(scope: Scope, job: Job): void {
    const already = this.live.get(job.id);
    if (already) {
      already.more = true;
      return;
    }
    const live: Live = {
      workspaceId: scope.workspaceId,
      job,
      steps: [],
      text: '',
      before: 0,
      since: Date.now(),
      answering: undefined,
      more: false,
      tell: new Set(),
    };
    this.live.set(job.id, live);
    void this.run(scope, live);
  }

  /** The person changed what the job is to do. What it was saying is no longer the answer. */
  turned(jobId: Id): void {
    const live = this.live.get(jobId);
    if (live) said(live);
  }

  /** What was done so far, and then what happens, until the job ends or waits. */
  async *watch(scope: Scope, job: Job): AsyncIterable<JobEvent> {
    const live = this.live.get(job.id);
    if (!live) {
      const trail = (await this.saved(scope.workspaceId, job.id)) ?? { steps: [], ms: 0 };
      yield { type: 'trail', trail, text: '' };
      // It says why, if the job failed.
      yield* (await this.options.framework()).watch(scope, job.id);
      return;
    }
    const events: (JobEvent | undefined)[] = [];
    let wake = () => {};
    const tell = (event?: JobEvent) => {
      events.push(event);
      wake();
    };
    live.tell.add(tell);
    try {
      yield { type: 'trail', trail: trailOf(live), text: live.text };
      while (true) {
        while (events.length > 0) {
          const event = events.shift();
          if (!event) return;
          yield event;
        }
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      live.tell.delete(tell);
    }
  }

  async inChat(workspaceId: Id, chatId: Id): Promise<{ [jobId: Id]: Trail }> {
    const rows = await this.options.db
      .selectFrom('trails')
      .select(['jobId', 'steps', 'ms'])
      .where((is) => is.and({ workspaceId, chatId }))
      .execute();
    return Object.fromEntries(
      rows.map(({ jobId, steps, ms }) => [jobId, { steps: JSON.parse(steps) as TrailStep[], ms }]),
    );
  }

  /** The framework stops next, and ends what is being followed. */
  stop(): void {
    this.stopped = true;
    for (const live of this.live.values()) for (const tell of live.tell) tell();
  }

  private async run(scope: Scope, live: Live): Promise<void> {
    const { id, chatId } = live.job;
    try {
      const framework = await this.options.framework();
      // Listening comes first, so that looking up what was saved misses nothing.
      const steps = atOnce(framework.watch(scope, id));
      const earlier = await this.saved(live.workspaceId, id);
      if (earlier) {
        live.steps = earlier.steps;
        live.before = earlier.ms;
      }
      let status = await this.take(live, steps, framework, scope);
      while (!this.stopped && (live.more || status === 'running' || status === 'queued')) {
        live.more = false;
        await sleep(50);
        status = await this.take(live, framework.watch(scope, id), framework, scope);
      }
      if (!this.stopped && status !== 'waiting' && status !== 'paused') {
        for (const step of live.steps) {
          if (step.type === 'tool' && step.state === 'doing') step.state = 'failed';
        }
        await this.save(live);
      }
    } catch (error) {
      if (!this.stopped) {
        this.options.log('warn', 'core', 'Could not follow a job', {
          jobId: id,
          problem: toFailure(error).message,
        });
      }
    }
    this.ended.set(chatId, Date.now());
    this.live.delete(id);
    for (const tell of live.tell) tell();
  }

  /** One stretch of work, until the job ends or waits. */
  private async take(
    live: Live,
    steps: AsyncIterable<Step>,
    framework: Framework,
    scope: Scope,
  ): Promise<JobStatus> {
    let begun = false;
    for await (const step of steps) {
      if (!begun) {
        begun = true;
        // A job that waited for the one before it in the chat was not working yet.
        live.since = Math.max(live.since, this.ended.get(live.job.chatId) ?? 0);
      }
      await this.add(live, step);
    }
    const { ms } = trailOf(live);
    live.before = ms;
    live.since = Date.now();
    live.answering = undefined;
    await this.save(live);
    return framework.status(scope, live.job.id);
  }

  private async add(live: Live, step: Step): Promise<void> {
    if (step.type === 'text') {
      if (live.text === '') live.answering = Date.now();
      live.text += step.text;
    } else if (step.type === 'thinking') {
      said(live);
      const last = live.steps.at(-1);
      if (last?.type === 'thinking') last.text += step.text;
      else live.steps.push({ type: 'thinking', text: step.text });
    } else if (step.type === 'using') {
      said(live);
      const about = this.about(step.input);
      const before = tool(live, step.id);
      // The same call again, such as after an approval.
      if (before) before.state = 'doing';
      else {
        const { id, action } = step;
        live.steps.push({ type: 'tool', id, action, state: 'doing', ...(about && { about }) });
      }
      await this.save(live);
      for (const tell of live.tell) tell({ type: 'trail', trail: trailOf(live), text: live.text });
      return;
    } else if (step.type === 'tool') {
      said(live);
      const { id = randomUUID(), action, result } = step;
      let entry = tool(live, id);
      if (!entry) {
        entry = { type: 'tool', id, action, state: 'doing' };
        live.steps.push(entry);
      }
      const problem = problemIn(result);
      entry.state = problem === undefined ? 'done' : 'failed';
      if (problem !== undefined) entry.problem = this.options.clean(problem).slice(0, 500);
      const file = await this.options.fileOf(live.workspaceId, `${live.job.id}/${id}`);
      if (file) {
        entry.fileId = file.id;
        for (const tell of live.tell) tell({ type: 'file', file });
      }
      await this.save(live);
      for (const tell of live.tell) tell({ type: 'trail', trail: trailOf(live), text: live.text });
      return;
    }
    for (const tell of live.tell) tell(step);
  }

  private about(input: Json | undefined): string | undefined {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
    for (const name of telling) {
      const value = input[name];
      if (typeof value !== 'string' || value.trim() === '') continue;
      const line = this.options.clean(value).trim().replace(/\s+/g, ' ');
      return line.length > longestAbout ? `${line.slice(0, longestAbout)}…` : line;
    }
    return undefined;
  }

  private async saved(workspaceId: Id, jobId: Id): Promise<Trail | undefined> {
    const row = await this.options.db
      .selectFrom('trails')
      .select(['steps', 'ms'])
      .where((is) => is.and({ workspaceId, jobId }))
      .executeTakeFirst();
    return row && { steps: JSON.parse(row.steps) as TrailStep[], ms: row.ms };
  }

  private async save(live: Live): Promise<void> {
    const { steps, ms } = trailOf(live);
    const kept = {
      steps: JSON.stringify(
        steps.map((step) =>
          step.type === 'tool' ? step : { ...step, text: this.options.clean(step.text) },
        ),
      ),
      ms,
    };
    const { workspaceId, job } = live;
    await this.options.db
      .insertInto('trails')
      .values({ workspaceId, jobId: job.id, chatId: job.chatId, ...kept })
      .onConflict((conflict) => conflict.column('jobId').doUpdateSet(kept))
      .execute();
  }
}

/** Asks for the first item now, and not when someone starts to read. */
async function* rest<T>(iterator: AsyncIterator<T>, first: Promise<IteratorResult<T>>) {
  for (let item = await first; !item.done; item = await iterator.next()) yield item.value;
}
function atOnce<T>(items: AsyncIterable<T>): AsyncIterable<T> {
  const iterator = items[Symbol.asyncIterator]();
  const first = iterator.next();
  // Whoever reads gets the error. Until then it must not count as one that nobody handles.
  first.catch(() => undefined);
  return rest(iterator, first);
}

/** What it said was not the answer after all, because it went on. */
function said(live: Live) {
  if (live.text.trim() !== '') live.steps.push({ type: 'text', text: live.text });
  live.text = '';
  live.answering = undefined;
}

const tool = ({ steps }: Live, id: Id) =>
  steps.find((step) => step.type === 'tool' && step.id === id) as
    Extract<TrailStep, { type: 'tool' }> | undefined;

function trailOf({ steps, before, since, answering }: Live): Trail {
  const ms = before + Math.max(0, (answering ?? Date.now()) - since);
  return { steps: structuredClone(steps), ms };
}

function problemIn(result: Json | undefined): string | undefined {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return undefined;
  return typeof result['error'] === 'string' ? result['error'] : undefined;
}
