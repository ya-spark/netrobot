import { randomUUID } from 'node:crypto';
import {
  type Change,
  type Id,
  ownMemory,
  type PendingChange,
  PluginFailure,
  type Scope,
  toFailure,
} from '@netrobot/contracts';
import type { ActivityLog } from '../data/activity.js';
import type { Database } from '../data/database.js';
import type { Plugins } from '../plugins.js';
import type { Jobs } from './jobs.js';
import type { Library } from './library.js';
import type { Memories } from './memories.js';
import type { Rules } from './rules.js';
import type { Scheduler } from './scheduler.js';
import type { Scopes } from './scopes.js';

export interface ChangesOptions {
  memories: Memories;
  db: Database;
  scopes: Scopes;
  activity: ActivityLog;
  plugins: () => Plugins;
  library: () => Library;
  rules: () => Rules;
  scheduler: () => Scheduler;
  jobs: Jobs;
  owner: () => Scope;
  /** The one agent that may ask for changes. */
  main: (workspaceId: Id) => Promise<Id | undefined>;
  pause: (scope: Scope, paused: boolean) => Promise<void>;
}

/** An agent that asks and asks cannot bury the person under cards. */
const mostWaiting = 20;

const no = (message: string) => new PluginFailure('not_allowed', message);

/**
 * Changes to NetroBot that the main assistant asks for. What only holds something back happens
 * at once. Everything else waits for a click by the signed-in owner, on the exact words shown.
 */
export class Changes {
  /** A plugin read from a link, kept until its click. */
  private readonly tokens = new Map<Id, string>();

  constructor(private readonly options: ChangesOptions) {}

  /** For a plugin that may manage NetroBot, working for the main assistant. */
  async ask(
    scope: Scope,
    change: Change,
  ): Promise<{ status: 'done' } | { status: 'waiting'; confirmationId: Id }> {
    const { workspaceId, agentId } = this.options.scopes.check(scope);
    if (agentId === undefined || agentId !== (await this.options.main(workspaceId))) {
      throw no('Only the main assistant can ask for changes to NetroBot.');
    }
    const shown = await this.describe(change);
    if (await this.onlyHoldsBack(change)) {
      await this.apply(change, true);
      await this.record(scope, { type: 'agent', id: agentId }, change, shown, 'default');
      return { status: 'done' };
    }
    const waiting = await this.rows(workspaceId);
    if (waiting.length >= mostWaiting) throw no('Too many changes are waiting already.');
    const id = randomUUID();
    if (change.type === 'plugin.add' && /^https?:/.test(change.from)) {
      const read = await this.options.library().fromLink(this.options.owner(), change.from);
      this.tokens.set(id, read.token);
      const words = `Add the plugin ${read.name} ${read.version} by ${read.author}, from ${change.from}. It can access: ${JSON.stringify(read.access)}`;
      await this.keep(workspaceId, id, agentId, change, words);
    } else await this.keep(workspaceId, id, agentId, change, shown);
    return { status: 'waiting', confirmationId: id };
  }

  async waiting(scope: Scope): Promise<PendingChange[]> {
    const workspaceId = this.person(scope);
    return (await this.rows(workspaceId)).map(({ id, shown, at }) => ({ id, shown, at }));
  }

  /** The owner's click. It counts only for the words that were on the screen. */
  async answer(scope: Scope, id: Id, shown: string, yes: boolean): Promise<void> {
    const workspaceId = this.person(scope);
    const row = (await this.rows(workspaceId)).find((item) => item.id === id);
    if (!row) throw new PluginFailure('not_found', 'That was answered already.');
    if (row.shown !== shown) throw no('This is not what was on the screen. Look at it again.');
    // Taken off first, so that a second click does nothing.
    const { numDeletedRows } = await this.options.db
      .deleteFrom('changes')
      .where((is) => is.and({ workspaceId, id }))
      .executeTakeFirst();
    if (numDeletedRows === 0n) return;
    if (!yes) return;
    const change = JSON.parse(row.change) as Change;
    const by = { type: 'agent' as const, id: row.agentId };
    const { userId } = this.options.scopes.check(scope);
    try {
      await this.apply(change, false, id);
    } catch (error) {
      await this.record(
        scope,
        by,
        change,
        row.shown,
        { userId: userId! },
        toFailure(error).message,
      );
      throw error;
    }
    await this.record(scope, by, change, row.shown, { userId: userId! });
  }

  private async onlyHoldsBack(change: Change): Promise<boolean> {
    switch (change.type) {
      case 'everything.pause':
      case 'job.stop':
      case 'schedule.pause':
        return true;
      case 'permission.save':
        return change.rule.id === undefined && change.rule.answer !== 'allow';
      case 'permission.delete': {
        const rules = await this.options.rules().list(this.options.owner());
        return rules.find(({ id }) => id === change.ruleId)?.answer === 'allow';
      }
      default:
        return false;
    }
  }

  private async apply(change: Change, fromAgent: boolean, id?: Id): Promise<void> {
    const owner = this.options.owner();
    const agents = () => this.options.plugins().use('agents');
    switch (change.type) {
      case 'everything.pause':
      case 'everything.resume': {
        const paused = change.type === 'everything.pause';
        const done = this.options.pause(owner, paused);
        // Not waited for, since it waits for the very job that asked.
        if (fromAgent) void done.catch(() => undefined);
        else await done;
        return;
      }
      case 'job.stop':
        void this.options.jobs.stop(owner, change.jobId).catch(() => undefined);
        return;
      case 'schedule.pause': {
        const rule = (await this.options.scheduler().list(owner)).find(
          (one) => one.rule.id === change.ruleId,
        )?.rule;
        if (!rule) throw new PluginFailure('not_found', 'That schedule does not exist.');
        const { name, on, start } = rule;
        await this.options.scheduler().save(owner, { id: rule.id, name, on, start, paused: true });
        return;
      }
      case 'schedule.save':
        await this.options.scheduler().save(owner, change.rule);
        return;
      case 'schedule.delete':
        return this.options.scheduler().delete(owner, change.ruleId);
      case 'permission.save':
        return this.options.rules().save(owner, change.rule);
      case 'permission.delete':
        return this.options.rules().delete(owner, change.ruleId);
      case 'agent.save': {
        const { id: agentId, ...agent } = change.agent;
        if (agentId !== undefined) {
          await (await agents()).update(owner, agentId, agent);
          return;
        }
        // Without a choice of its own, it uses the AI model of the one that made it.
        const list = await agents();
        const main = await this.options.main(owner.workspaceId);
        const model = agent.model ?? (main ? (await list.get(owner, main))?.model : undefined);
        await list.create(owner, { ...agent, ...(model && { model }) });
        return;
      }
      case 'agent.delete':
        await this.options.memories.keepOf(owner, change.agentId);
        return (await agents()).delete(owner, change.agentId);
      case 'plugin.add': {
        const library = this.options.library();
        if (!/^https?:/.test(change.from)) return library.bringBack(owner, change.from);
        const token = this.tokens.get(id!);
        if (!token) throw new PluginFailure('invalid', 'Ask for this again.');
        return library.add(owner, token);
      }
      case 'plugin.delete':
        return this.options.library().remove(owner, change.pluginId);
      default:
        throw new PluginFailure('unavailable', 'Do this one on its screen in NetroBot.');
    }
  }

  /** In plain words, with everything that will change. */
  private async describe(change: Change): Promise<string> {
    const owner = this.options.owner();
    const agents = await (await this.options.plugins().use('agents')).list(owner);
    const agent = (id: Id) => agents.find((one) => one.id === id)?.name ?? 'an agent';
    const schedule = async (id: Id) =>
      (await this.options.scheduler().list(owner)).find((one) => one.rule.id === id)?.rule.name ??
      'a schedule';
    switch (change.type) {
      case 'everything.pause':
        return 'Pause everything';
      case 'everything.resume':
        return 'Start everything again after the pause';
      case 'job.stop':
        return 'Stop a task that is running';
      case 'schedule.pause':
        return `Pause the schedule "${await schedule(change.ruleId)}"`;
      case 'schedule.delete':
        return `Delete the schedule "${await schedule(change.ruleId)}"`;
      case 'schedule.save': {
        const { id, name, on, start, paused } = change.rule;
        const when = 'cron' in on ? `at "${on.cron}" (${on.timeZone})` : `on ${on.type}`;
        const what =
          start.type === 'agent' ? `${agent(start.agentId)}: ${start.text}` : 'a workflow';
        const verb = id === undefined ? 'Add' : 'Change';
        return `${verb} the schedule "${name}" ${when}${paused ? ', paused' : ''}.\n${what}`;
      }
      case 'permission.save':
        return await this.options.rules().describe(owner, change.rule);
      case 'permission.delete': {
        const rules = await this.options.rules().list(owner);
        const rule = rules.find(({ id }) => id === change.ruleId);
        if (!rule) throw new PluginFailure('not_found', 'That rule does not exist.');
        return `Delete the rule: ${rule.text}`;
      }
      case 'agent.save': {
        const {
          id,
          name,
          role,
          instructions,
          gatewayIds = [],
          skillIds = [],
          memoryIds,
        } = change.agent;
        const memories = await this.options.memories.list(owner);
        const gateways = await (await this.options.plugins().use('gateways')).list(owner);
        const skills = await (await this.options.plugins().use('agents')).skills(owner);
        const names = (ids: Id[], all: { id: Id; name: string }[]) =>
          ids.map((one) => all.find((item) => item.id === one)?.name ?? one).join(', ') ||
          'nothing';
        return [
          `${id === undefined ? 'Create' : 'Change'} the agent "${name}"${role ? ` (${role})` : ''}.`,
          `It can reach: ${names(gatewayIds, gateways)}.`,
          ...(skillIds.length > 0 ? [`Skills: ${names(skillIds, skills)}.`] : []),
          ...(memoryIds
            ? [`Memories: ${names(memoryIds, [...memories, { id: ownMemory, name: 'its own' }])}.`]
            : []),
          `Its instructions:\n${instructions}`,
        ].join('\n');
      }
      case 'agent.delete':
        return `Delete the agent "${agent(change.agentId)}"`;
      case 'plugin.add':
        return `Add the plugin "${change.from}"`;
      case 'plugin.delete':
        return `Delete the plugin "${change.pluginId}"`;
      default:
        throw new PluginFailure('unavailable', 'Do this one on its screen in NetroBot.');
    }
  }

  private async keep(workspaceId: Id, id: Id, agentId: Id, change: Change, shown: string) {
    await this.options.db
      .insertInto('changes')
      .values({
        workspaceId,
        id,
        agentId,
        change: JSON.stringify(change),
        shown,
        at: new Date().toISOString(),
      })
      .execute();
  }

  private record(
    scope: Scope,
    by: { type: 'agent'; id: Id },
    change: Change,
    summary: string,
    decidedBy: 'default' | { userId: Id },
    problem?: string,
  ) {
    return this.options.activity.add(scope, {
      by,
      action: `netrobot.${change.type}`,
      summary: problem === undefined ? summary : `${summary} (${problem})`,
      result: problem === undefined ? 'done' : 'failed',
      decidedBy,
    });
  }

  private rows(workspaceId: Id) {
    return this.options.db
      .selectFrom('changes')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .orderBy('at')
      .execute();
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) throw no('Only you can confirm a change.');
    return workspaceId;
  }
}
