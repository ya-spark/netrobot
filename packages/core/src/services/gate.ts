import {
  type Action,
  type Activity,
  alwaysAsk,
  type Decision,
  type Effect,
  type Id,
  type Json,
  type Permission,
  PluginFailure,
  type Safety,
  type Scope,
  toFailure,
} from '@netrobot/contracts';
import { z } from 'zod';
import type { ActivityLog } from '../data/activity.js';
import type { Database } from '../data/database.js';
import type { Redactor } from '../data/redact.js';
import type { Tables } from '../data/tables.js';
import { limited } from '../supervisor.js';
import type { EventHub } from './events.js';
import type { Pause } from './pause.js';
import type { Scopes } from './scopes.js';

export interface GateOptions {
  db: Database;
  scopes: Scopes;
  activity: ActivityLog;
  redactor: Redactor;
  events: EventHub;
  pause: Pause;
  safety: () => Promise<Safety>;
  /** A rule in plain words, with names in place of ids. */
  describe: (scope: Scope, rule: Permission) => Promise<string>;
  /** Milliseconds for the safety plugin to answer. */
  limit?: number;
}

type Call = Tables['calls'];
type DecidedBy = Activity['decidedBy'];

const effects = [
  'read',
  'draft',
  'change',
  'send',
  'post',
  'spend',
  'delete',
  'erase',
  'run',
] as const satisfies readonly Effect[];

const actionShape = z.strictObject({
  name: z.string().min(1),
  effect: z.enum(effects),
  summary: z.string().min(1),
  details: z.json(),
  targets: z.record(z.string(), z.array(z.string())),
});

const ruleId = z.string().optional();
const decisionShape = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('allow'), ruleId }),
  z.object({ answer: z.literal('ask'), ruleId, approvalId: z.string().min(1) }),
  z.object({ answer: z.literal('deny'), ruleId, reason: z.string() }),
]);

/** These change nothing, so doing one again does no harm. */
const repeatable: readonly Effect[] = ['read', 'draft'];

/**
 * Every action with an effect goes through here. The safety plugin decides, and the gate
 * enforces it: no answer means no, an approval covers exactly what the person saw, and nothing
 * is done twice.
 */
export class Gate {
  /** Actions under way, so that the same call made twice at once is one action. */
  private readonly open = new Map<string, { action: string; result: Promise<Json> }>();

  constructor(private readonly options: GateOptions) {}

  async act(
    pluginId: string,
    scope: Scope,
    callId: Id,
    given: Action,
    run: (details: Json) => Promise<Json>,
  ): Promise<Json> {
    const { workspaceId } = this.options.scopes.check(scope);
    const parsed = actionShape.safeParse(given);
    if (!parsed.success || typeof callId !== 'string' || callId === '') {
      throw new PluginFailure('invalid', 'That is not a complete action.');
    }
    const work = new Work(this.options, pluginId, scope, callId, parsed.data as Action);
    const key = JSON.stringify([workspaceId, pluginId, callId]);
    const same = this.open.get(key);
    if (same) {
      if (same.action !== work.content) throw changed();
      return same.result;
    }
    const result = work.perform(run);
    this.open.set(key, { action: work.content, result });
    try {
      return await result;
    } finally {
      this.open.delete(key);
    }
  }

  /** What is waiting for a person, exactly as it will be done. */
  async waiting(
    scope: Scope,
  ): Promise<{ approvalId: Id; agentId?: Id; chatId?: Id; action: Action }[]> {
    const { workspaceId } = this.options.scopes.check(scope);
    const rows = await this.options.db
      .selectFrom('calls')
      .leftJoin('jobs', (join) =>
        join
          .onRef('jobs.id', '=', 'calls.jobId')
          .onRef('jobs.workspaceId', '=', 'calls.workspaceId'),
      )
      .select(['calls.approvalId', 'calls.agentId', 'calls.action', 'jobs.chatId'])
      .where('calls.workspaceId', '=', workspaceId)
      .where('calls.state', '=', 'waiting')
      .orderBy('calls.at')
      .execute();
    return rows.map(({ approvalId, agentId, chatId, action }) => ({
      approvalId: approvalId!,
      ...(agentId !== null && { agentId }),
      ...(chatId !== null && { chatId }),
      action: JSON.parse(action) as Action,
    }));
  }

  /** Only for a person who has signed in. A plugin has no way to reach this. */
  async answer(
    scope: Scope,
    approvalId: Id,
    answer: 'allow' | 'deny',
    keep?: Pick<Permission, 'agentId' | 'action' | 'only' | 'until'>,
    edited?: Json,
  ): Promise<void> {
    const { db, scopes, activity, events, safety, limit = 5000 } = this.options;
    const { workspaceId, userId } = scopes.check(scope);
    if (userId === undefined) throw new PluginFailure('not_allowed', 'A person must answer this.');
    const asked = db
      .selectFrom('calls')
      .selectAll()
      .where((is) => is.and({ workspaceId, approvalId, state: 'waiting' }));
    const row = await asked.executeTakeFirst();
    if (!row) throw notWaiting();
    const action = JSON.parse(row.action) as Action;
    if (keep && answer === 'allow' && alwaysAsk.includes(action.effect)) {
      throw new PluginFailure('not_allowed', 'This has to be asked every time.');
    }
    const plugin = await safety();
    await limited(limit, 'Saving the answer', plugin.answer(scope, approvalId, answer, keep));
    if (edited !== undefined && answer === 'allow') {
      await db
        .insertInto('edits')
        .values({ workspaceId, approvalId, details: JSON.stringify(edited) })
        .execute();
    }
    const { numUpdatedRows } = await db
      .updateTable('calls')
      .set({ state: answer === 'allow' ? 'allowed' : 'denied', answeredBy: userId })
      .where((is) => is.and({ workspaceId, approvalId, state: 'waiting' }))
      .executeTakeFirst();
    if (numUpdatedRows === 0n) throw notWaiting();
    if (answer === 'deny') {
      await activity.add(scope, {
        ...entry(row, action),
        result: 'refused',
        decidedBy: { userId },
      });
    }
    events.emit(scope, 'approval.answered', { approvalId, answer });
  }

  /** Forgets finished calls from before a time. Those still waiting stay. */
  async forget(before: string): Promise<void> {
    await this.options.db
      .deleteFrom('calls')
      .where('state', 'in', ['done', 'failed', 'denied'])
      .where('at', '<', before)
      .execute();
  }
}

/** One action, from being asked for to being done or refused. */
class Work {
  /** The same action always gives the same text, whatever order its fields are in. */
  readonly content: string;
  private readonly place: Pick<Call, 'workspaceId' | 'pluginId' | 'callId'>;
  private readonly entry: ReturnType<typeof entry>;

  constructor(
    private readonly core: GateOptions,
    pluginId: string,
    private readonly scope: Scope,
    callId: Id,
    private readonly action: Action,
  ) {
    this.content = JSON.stringify(sorted(action as unknown as Json));
    const { workspaceId, agentId = null, jobId = null } = scope;
    this.place = { workspaceId, pluginId, callId };
    this.entry = entry({ pluginId, agentId, jobId }, action, scope.userId);
  }

  async perform(run: (details: Json) => Promise<Json>): Promise<Json> {
    const before = await this.find();
    if (before && !this.isSame(before)) return this.refuse(changed(), 'default');
    if (before?.state === 'done') return JSON.parse(before.result!) as Json;
    if (before?.state === 'failed') throw toFailure(JSON.parse(before.result!));
    if (before?.state === 'denied') {
      throw new PluginFailure('not_allowed', 'A person did not allow this.');
    }
    const again = repeatable.includes(this.action.effect);
    if (before?.state === 'running' && !again) {
      const cutOff = new PluginFailure(
        'failed',
        'The program stopped while this was being done, so it may have happened. Check before trying again.',
      );
      return this.fail(cutOff, 'default');
    }

    this.refuseIfPaused();
    const decidedBy = await this.decide(before);
    // A pause can come while the safety plugin is thinking.
    this.refuseIfPaused();
    const edited = await this.edited(before);
    const entry =
      edited === undefined
        ? this.entry
        : { ...this.entry, summary: `${this.entry.summary} (changed by you first)` };
    await this.save({ state: 'running' });
    let result: Json;
    try {
      result = (await run(edited === undefined ? this.action.details : edited)) ?? null;
    } catch (error) {
      // The same call cannot be tried again, because it may have done something before it failed.
      return this.fail(toFailure(error), decidedBy, again);
    }
    result = this.core.redactor.cleanAll(result);
    await this.save({ state: 'done', result: JSON.stringify(result) });
    await this.core.activity.add(this.scope, { ...entry, result: 'done', decidedBy });
    return result;
  }

  private async edited(before: Call | undefined): Promise<Json | undefined> {
    if (before?.state !== 'allowed' || before.approvalId === null) return undefined;
    const row = await this.core.db
      .selectFrom('edits')
      .select('details')
      .where('workspaceId', '=', this.place.workspaceId)
      .where('approvalId', '=', before.approvalId)
      .executeTakeFirst();
    return row && (JSON.parse(row.details) as Json);
  }

  /** Who or what allows it. Throws if nothing does. */
  private async decide(before: Call | undefined): Promise<DecidedBy> {
    const { name, effect, targets } = this.action;
    const asksAlways = alwaysAsk.includes(effect);
    if (before?.state === 'waiting' || before?.state === 'allowed') {
      // The rules may have changed since. This looks, without asking the person again.
      const now = await this.ask((safety) => safety.preview(this.scope, { name, effect, targets }));
      if (now !== 'deny') {
        if (before.state === 'allowed') return { userId: before.answeredBy! };
        if (now !== 'allow' || asksAlways) throw needsApproval(before.approvalId!);
      }
    }

    const answer = await this.ask((safety) => safety.decide(this.scope, this.action));
    const parsed = decisionShape.safeParse(answer);
    if (!parsed.success) return this.refuse(noAnswer(), 'no answer');
    const decision = parsed.data as Decision;
    const by: DecidedBy =
      decision.ruleId === undefined ? 'default' : await this.rule(decision.ruleId);
    if (decision.answer === 'deny') {
      return this.refuse(new PluginFailure('not_allowed', decision.reason), by);
    }
    if (decision.answer === 'allow') {
      if (!asksAlways) return by;
      const mustAsk =
        'A person must be asked about this every time, and the safety plugin did not.';
      return this.refuse(new PluginFailure('not_allowed', mustAsk), 'no answer');
    }
    const { approvalId } = decision;
    try {
      await this.save({ state: 'waiting', approvalId });
    } catch {
      // Two actions can never share one approval.
      return this.refuse(noAnswer(), 'no answer');
    }
    this.core.events.emit(this.scope, 'approval.requested', { approvalId });
    throw needsApproval(approvalId);
  }

  private async ask<T>(question: (safety: Safety) => Promise<T>): Promise<T> {
    const { safety, limit = 5000 } = this.core;
    const answer = async () => question(await safety());
    try {
      return await limited(limit, 'The safety plugin', answer());
    } catch {
      return this.refuse(noAnswer(), 'no answer');
    }
  }

  /** Keeps the wording, so that the history makes sense after the rule is gone. */
  private async rule(id: Id): Promise<DecidedBy> {
    const rules = await this.ask((safety) => safety.rules(this.scope));
    const rule = Array.isArray(rules) ? rules.find((item) => item?.id === id) : undefined;
    const text = rule
      ? await this.core.describe(this.scope, rule)
      : 'This rule could not be found.';
    return { ruleId: id, ruleText: text };
  }

  private refuseIfPaused() {
    if (!this.core.pause.isOn(this.place.workspaceId)) return;
    // Not kept in the history, because the framework tries again until the pause is over.
    throw new PluginFailure('unavailable', 'Everything is paused.', { retry: true });
  }

  private async refuse(failure: PluginFailure, decidedBy: DecidedBy): Promise<never> {
    await this.core.activity.add(this.scope, { ...this.entry, result: 'refused', decidedBy });
    throw failure;
  }

  private async fail(given: PluginFailure, decidedBy: DecidedBy, again = false): Promise<never> {
    const { code, message, retry } = given;
    const failure = new PluginFailure(code, this.core.redactor.clean(message), {
      retry: retry && again,
      cause: given.cause,
    });
    if (again) {
      await this.core.db
        .deleteFrom('calls')
        .where((is) => is.and(this.place))
        .execute();
    } else {
      const result = JSON.stringify({ code, message: failure.message, retry: false });
      await this.save({ state: 'failed', result });
    }
    await this.core.activity.add(this.scope, { ...this.entry, result: 'failed', decidedBy });
    throw failure;
  }

  private isSame({ action, agentId }: Call): boolean {
    return action === this.content && agentId === (this.scope.agentId ?? null);
  }

  private find(): Promise<Call | undefined> {
    return this.core.db
      .selectFrom('calls')
      .selectAll()
      .where((is) => is.and(this.place))
      .executeTakeFirst();
  }

  private async save(change: Pick<Call, 'state'> & Partial<Call>): Promise<void> {
    const at = new Date().toISOString();
    await this.core.db
      .insertInto('calls')
      .values({
        ...this.place,
        action: this.content,
        agentId: this.scope.agentId ?? null,
        jobId: this.scope.jobId ?? null,
        approvalId: null,
        answeredBy: null,
        result: null,
        at,
        ...change,
      })
      .onConflict((conflict) =>
        conflict.columns(['workspaceId', 'pluginId', 'callId']).doUpdateSet({ at, ...change }),
      )
      .execute();
  }
}

const changed = () =>
  new PluginFailure('not_allowed', 'This is not the same action as before, so it was refused.');
const noAnswer = () =>
  new PluginFailure('not_allowed', 'The safety plugin gave no answer, so this was refused.');
const notWaiting = () => new PluginFailure('not_found', 'That request is no longer waiting.');
const needsApproval = (approvalId: Id) =>
  new PluginFailure('needs_approval', 'This is waiting for a person to allow it.', { approvalId });

function entry(
  { pluginId, agentId, jobId }: Pick<Call, 'pluginId' | 'agentId' | 'jobId'>,
  { name, summary }: Action,
  userId?: Id,
): Omit<Activity, 'id' | 'at' | 'result' | 'decidedBy'> {
  const by: Activity['by'] =
    agentId !== null
      ? { type: 'agent', id: agentId }
      : userId !== undefined
        ? { type: 'user', id: userId }
        : { type: 'plugin', id: pluginId };
  return { by, pluginId, ...(jobId !== null && { jobId }), action: name, summary };
}

function sorted(value: Json): Json {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key]!)]),
  );
}
