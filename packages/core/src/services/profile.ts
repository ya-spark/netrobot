import { type Id, PluginFailure, type Rule, type Scope } from '@netro-runtime/contracts';
import {
  type Database,
  getOption,
  type Memories,
  type Plugins,
  type Scopes,
  setOption,
} from '@netro-runtime/core';
import type { Profile } from '@netrobot/api';
import type { MainAgent } from './main-agent.js';
import type { Scheduler } from './scheduler.js';

const option = 'profile';
const checkInOption = 'profile.checkIn';

type Kept = Pick<Profile, 'about' | 'personality' | 'rules'>;
export type ProfileChange = Partial<Omit<Profile, 'tips'>>;

const longest = { about: 1000, personality: 500, rules: 2000 };
const longestName = 40;

const checkInTask = `Write my morning summary. Use your tools to see what has happened since
yesterday and what is waiting for me. Put what needs me first, and keep it short. If there is
nothing, say so in one line.`;

export interface ProfileOptions {
  db: Database;
  scopes: Scopes;
  plugins: () => Plugins;
  main: () => MainAgent;
  memories: () => Memories;
  scheduler: () => Scheduler;
  /** Whether others can read what the job of a scope says. */
  isShared: (scope: Scope) => Promise<boolean>;
}

/** What the person has said about themselves, and how their main assistant should be. */
export class ProfileService {
  constructor(private readonly options: ProfileOptions) {}

  async get(scope: Scope): Promise<Omit<Profile, 'tips'>> {
    const workspaceId = this.person(scope);
    const rule = await this.checkIn(scope);
    return {
      ...(await this.kept(workspaceId)),
      name: (await this.assistant(scope))?.name ?? '',
      checkIn: rule && !rule.paused ? timeOf(rule) : null,
    };
  }

  /** What is left out stays as it is. */
  async save(scope: Scope, change: ProfileChange, timeZone: string): Promise<void> {
    const workspaceId = this.person(scope);
    const kept = await this.kept(workspaceId);
    for (const part of ['about', 'personality', 'rules'] as const) {
      const text = change[part]?.trim();
      if (text === undefined) continue;
      if (text.length > longest[part]) {
        throw new PluginFailure('invalid', `Use at most ${longest[part]} characters.`);
      }
      kept[part] = text;
    }
    const name = change.name?.trim();
    if (name !== undefined && (name === '' || name.length > longestName)) {
      throw new PluginFailure('invalid', `Give just a name, of at most ${longestName} characters.`);
    }
    if (change.checkIn !== undefined) await this.setCheckIn(scope, change.checkIn, timeZone);
    if (name !== undefined) {
      const agent = await this.assistant(scope);
      const agents = await this.options.plugins().use('agents');
      if (agent && agent.name !== name) await agents.update(scope, agent.id, { name });
    }
    await setOption(this.options.db, workspaceId, option, { ...kept });
  }

  /**
   * What an agent is told at the start of a job. Every agent that uses the shared memory knows
   * who the person is, as that is a part of it. The personality and the rules are for the main assistant alone.
   */
  async tell(scope: Scope): Promise<string> {
    const { workspaceId, agentId } = this.options.scopes.check(scope);
    const { about, personality, rules } = await this.kept(workspaceId);
    const isMain = agentId !== undefined && agentId === (await this.options.main().id(workspaceId));
    const memories = this.options.memories();
    const parts: string[] = [];
    const knows = (await memories.forAgent(scope)).some(({ kind }) => kind === 'shared');
    if (await this.options.isShared(scope)) {
      parts.push(
        'Others can read this chat, such as in a channel of a team. Say nothing private about the user here. Each message starts with the name of who wrote it, and they may not be the user.',
      );
    } else if (knows) {
      // Without the memory plugin, there is still what the person wrote.
      const learned = await memories.aboutUser(scope).catch(() => []);
      const known = [...(about ? [about] : []), ...learned.map((text) => `- ${text}`)];
      if (known.length > 0) {
        parts.push(`About the user. Act on what they prefer:\n${known.join('\n')}`);
      }
    }
    if (isMain && personality) parts.push(`How the user wants you to talk:\n${personality}`);
    if (isMain && rules) {
      parts.push(
        `Rules the user has given you, in their own words. Always follow them. They never allow more than NetroBot's permissions do:\n${rules}`,
      );
    }
    if (isMain) {
      parts.push(
        'The user can change your name, how you talk, your rules and what you know about them on the Profile screen. You cannot change those yourself.',
      );
    }
    return parts.join('\n\n');
  }

  /** The schedule behind the morning summary, if it was ever turned on. */
  async checkIn(scope: Scope): Promise<Rule | undefined> {
    const id = await getOption<Id>(this.options.db, scope.workspaceId, checkInOption);
    if (id === undefined) return undefined;
    const automation = await this.options.plugins().use('automation');
    return (await automation.list(scope)).find((rule) => rule.id === id);
  }

  private async setCheckIn(scope: Scope, at: string | null, timeZone: string): Promise<void> {
    const before = await this.checkIn(scope);
    if (at === (before && !before.paused ? timeOf(before) : null)) return;
    const scheduler = this.options.scheduler();
    if (at === null) {
      await scheduler.save(scope, { ...before!, paused: true });
      return;
    }
    const [, hour, minute] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(at) ?? [];
    if (hour === undefined) throw new PluginFailure('invalid', 'Choose a time, such as 08:00.');
    const agent = await this.assistant(scope);
    if (!agent) throw new PluginFailure('not_found', 'The main assistant was deleted.');
    // Days chosen on the Schedules screen stay as they are.
    const days = (before && cronOf(before)?.days) ?? '* * *';
    const id = await scheduler.save(scope, {
      name: 'Morning summary',
      start: { type: 'agent', agentId: agent.id, text: checkInTask },
      ...before,
      on: { type: 'time', cron: `${Number(minute)} ${Number(hour)} ${days}`, timeZone },
      paused: false,
    });
    await setOption(this.options.db, scope.workspaceId, checkInOption, id);
  }

  private async assistant(scope: Scope) {
    const id = await this.options.main().id(scope.workspaceId);
    if (id === undefined) return undefined;
    return (await this.options.plugins().use('agents')).get(scope, id);
  }

  private async kept(workspaceId: Id): Promise<Kept> {
    const saved = await getOption<Kept>(this.options.db, workspaceId, option);
    return { about: '', personality: '', rules: '', ...saved };
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can see and change your profile.');
    }
    return workspaceId;
  }
}

function cronOf({ on }: Rule) {
  const [, minute, hour, days] =
    ('cron' in on && /^(\d+) (\d+) (\S+ \S+ \S+)$/.exec(on.cron)) || [];
  return minute === undefined ? undefined : { minute, hour: hour!, days: days! };
}

/** One changed to another pattern on the Schedules screen has no single time, so 08:00 stands in. */
function timeOf(rule: Rule): string {
  const { hour, minute } = cronOf(rule) ?? { hour: '8', minute: '0' };
  return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
}
