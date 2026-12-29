import { type Id, PluginFailure, type Scope } from '@netrobot/contracts';
import type { Tip } from '@netrobot/contracts/api';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { Plugins } from '../plugins.js';
import type { BackupService } from './backups.js';
import type { Channels } from './channels.js';
import type { Connections } from './connections.js';
import type { Costs } from './costs.js';
import type { ProfileService } from './profile.js';
import type { Rules } from './rules.js';
import type { Scopes } from './scopes.js';
import { starters } from './starters.js';

const option = 'tips';
const day = 24 * 60 * 60_000;
/** From one tip to the next. */
const apart = 3 * day;

type State = {
  off?: boolean;
  /** When the last one was first shown. */
  last?: string;
  shown?: string[];
  /** The one that is showing. */
  now?: string;
};

export interface TipsOptions {
  db: Database;
  scopes: Scopes;
  plugins: () => Plugins;
  connections: () => Connections;
  channels: () => Channels;
  backups: () => BackupService;
  costs: () => Costs;
  rules: () => Rules;
  profile: ProfileService;
}

/** Now and then, points out something the person has not used yet. Each is shown only once. */
export class Tips {
  constructor(private readonly options: TipsOptions) {}

  /** The most useful first, each with whether the person already uses it. */
  private readonly all: (Tip & { used: (scope: Scope) => Promise<boolean> })[] = [
    {
      id: 'gmail',
      text: 'I can sort your inbox and draft replies. Sending waits for your approval, unless you make a rule that allows it.',
      label: 'Connect Gmail',
      to: 'gateways',
      used: async (scope) =>
        this.missing('gmail') || (await this.options.connections().signedIn(scope, 'gmail')),
    },
    {
      id: 'schedules',
      text: 'Work can start by itself, such as the news every morning or a job search every Monday.',
      label: 'See schedules',
      to: 'schedules',
      used: async (scope) => {
        const own = await this.options.profile.checkIn(scope);
        const rules = await (await this.options.plugins().use('automation')).list(scope);
        // One that comes switched off is not used yet.
        return rules.some(({ id, paused }) => !paused && id !== own?.id);
      },
    },
    {
      id: 'agents',
      text: 'You can make an agent for one kind of work, such as your inbox or your studies. I can then pass it tasks.',
      label: 'Make an agent',
      to: 'agent',
      used: async (scope) =>
        (await (await this.options.plugins().use('agents')).list(scope)).length > 1,
    },
    {
      id: 'telegram',
      text: 'You can write to me from your phone through Telegram.',
      label: 'Set up Telegram',
      to: 'plugins/channels',
      used: async (scope) =>
        this.missing('telegram') || (await this.options.channels().senders(scope)).length > 0,
    },
    {
      id: 'skills',
      text: 'A skill tells an agent how to do a job, in plain words. You have some to start with, such as a resume writer, and can write your own.',
      label: 'See skills',
      to: 'skills',
      used: async (scope) =>
        (await (await this.options.plugins().use('agents')).skills(scope)).some(
          ({ name }) => !starters.some((starter) => starter.name === name),
        ),
    },
    {
      id: 'backups',
      text: 'A backup keeps your data safe if this computer breaks. NetroBot can make one every day or every week.',
      label: 'Turn on backups',
      to: 'settings/backups',
      used: async (scope) => (await this.options.backups().view(scope)).every !== 'off',
    },
    {
      id: 'permissions',
      text: 'You can decide once what agents may do, so that they ask you less often, or never do something at all.',
      label: 'Add a rule',
      to: 'permissions',
      used: async (scope) => (await this.options.rules().list(scope)).length > 0,
    },
    {
      id: 'cap',
      text: 'You can set a monthly limit for AI costs. At the limit, agents stop and ask.',
      label: 'Set a limit',
      to: 'settings/costs',
      used: async (scope) => (await this.options.costs().summary(scope)).cap !== null,
    },
  ];

  /** The tip to show, if it is time for one. */
  async get(scope: Scope): Promise<Tip | undefined> {
    const workspaceId = this.person(scope);
    const state = await this.state(workspaceId);
    if (state.off) return undefined;
    const due = state.last === undefined || Date.now() - Date.parse(state.last) >= apart;
    if (!due) {
      const now = this.all.find(({ id }) => id === state.now);
      return now && !(await this.used(now, scope)) ? plain(now) : undefined;
    }
    for (const tip of this.all) {
      if (state.shown?.includes(tip.id) || (await this.used(tip, scope))) continue;
      await setOption(this.options.db, workspaceId, option, {
        last: new Date().toISOString(),
        shown: [...(state.shown ?? []), tip.id],
        now: tip.id,
      });
      return plain(tip);
    }
    return undefined;
  }

  /** The person has seen it. */
  async close(scope: Scope, id: string): Promise<void> {
    const workspaceId = this.person(scope);
    const { now, ...state } = await this.state(workspaceId);
    if (now === id) await setOption(this.options.db, workspaceId, option, state);
  }

  async on(scope: Scope): Promise<boolean> {
    return (await this.state(this.person(scope))).off !== true;
  }

  async set(scope: Scope, on: boolean): Promise<void> {
    const workspaceId = this.person(scope);
    const { now: _, ...state } = await this.state(workspaceId);
    await setOption(this.options.db, workspaceId, option, { ...state, off: !on });
  }

  /** After setup, the first one waits a day. */
  async begin(scope: Scope): Promise<void> {
    const last = new Date(Date.now() - apart + day).toISOString();
    await setOption(this.options.db, this.person(scope), option, { last });
  }

  private missing(pluginId: string): boolean {
    return !this.options
      .plugins()
      .status()
      .some(({ id }) => id === pluginId);
  }

  /** One that cannot be looked up, because its plugin is off, is not suggested. */
  private used(tip: (typeof this.all)[number], scope: Scope): Promise<boolean> {
    return tip.used(scope).catch(() => true);
  }

  private async state(workspaceId: Id): Promise<State> {
    return (await getOption<State>(this.options.db, workspaceId, option)) ?? {};
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) throw new PluginFailure('not_allowed', 'Tips are for you alone.');
    return workspaceId;
  }
}

const plain = ({ id, text, label, to }: Tip): Tip => ({ id, text, label, to });
