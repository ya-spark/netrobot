import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  calls,
  type Id,
  type Interfaces,
  type Job,
  type LeftBehind,
  type Movable,
  PluginFailure,
  type PluginType,
  type Scope,
  singleTypes,
  toFailure,
} from '@netrobot/contracts';
import type { ActivityLog } from './data/activity.js';
import { backUp } from './data/backup.js';
import type { Database } from './data/database.js';
import type { DataFolder } from './data/folder.js';
import type { Log } from './data/log.js';
import { everywhere } from './data/options.js';
import type { Tables } from './data/tables.js';
import type { PluginPackage } from './packages.js';
import type { Loaded, Placed, Plugins } from './plugins.js';
import { activate, turnedOff } from './recovery.js';
import type { EventHub } from './services/events.js';
import type { Scopes } from './services/scopes.js';

export interface ReplacerOptions {
  db: Database;
  scopes: Scopes;
  plugins: Plugins;
  packages: PluginPackage[];
  folder: DataFolder;
  activity: ActivityLog;
  events: EventHub;
  log: Log;
  /** Milliseconds to wait for work under way. */
  drain?: number;
}

/** What the owner sees, and agrees to, before a plugin is replaced. */
export interface Plan {
  slot: string;
  from: string;
  to: string;
  moved: number;
  left: LeftBehind[];
  /** Why nothing can be moved, when the present plugin is broken. */
  unreadable?: string;
  /** Jobs that have to be stopped, because another framework cannot carry on with them. */
  jobs: Job[];
}

type Activation = Omit<Tables['activations'], 'seq'> & { seq: number };

/**
 * The product never goes back to an older one of these by itself. The older safety plugin may not
 * have a rule that was added since, and the older accounts plugin may still take an old password.
 */
const ownerDecides: readonly PluginType[] = ['accounts', 'safety'];

const holdsData = (type: PluginType) => 'export' in calls[type];

/** Replaces plugins, goes back to earlier ones, and remembers which one does each job. */
export class Replacer {
  /** One change at a time. */
  private busy = false;
  private ready = false;
  private goingBack: Promise<void> = Promise.resolve();

  constructor(private readonly core: ReplacerOptions) {}

  /** The plugins to start. The others stay off until they replace one of these. */
  async chosen(): Promise<Placed[]> {
    const rows = await this.rows();
    const off = await turnedOff(this.core.db);
    const active = rows.filter(({ state }) => state === 'active');
    const placed: Placed[] = [];
    for (const row of active) {
      const found = off.includes(row.pluginId) ? undefined : this.package(row.pluginId);
      if (found) placed.push({ ...found, slot: row.slot, dataSet: row.dataSet });
    }
    const taken = new Set(active.map(({ slot }) => slot));
    const known = new Set(rows.map(({ pluginId }) => pluginId));
    // The ones that come with the product go first where only one can be on.
    const fresh = [...this.core.packages].sort((a, b) => Number(b.bundled) - Number(a.bundled));
    for (const item of fresh) {
      const { id, type } = item.manifest;
      const slot = singleTypes.includes(type) ? type : id;
      if (known.has(id) || taken.has(slot) || off.includes(id)) continue;
      taken.add(slot);
      placed.push({ ...item, slot, dataSet: id });
    }
    return placed;
  }

  /** Remembers what works, and goes back where something does not. */
  async started(): Promise<void> {
    this.ready = true;
    const rows = await this.rows();
    for (const { package: item, slot, dataSet } of this.running()) {
      const { id } = item.manifest;
      const worked = this.isActive(id) ? 1 : 0;
      const row = rows.find((one) => one.dataSet === dataSet);
      if (!row) await this.insert({ slot, pluginId: id, dataSet, state: 'active', worked });
      else if (worked && !row.worked) await this.update(row, { worked });
    }
    const slots = new Set((await this.rows()).map(({ slot }) => slot));
    for (const slot of slots) {
      const current = this.core.plugins.current(slot);
      if (!current || !this.isActive(current.package.manifest.id)) await this.fallBack(slot);
    }
  }

  /** Called whenever a plugin fails, such as after crashing too often. */
  async failed(slot: string, dataSet: string): Promise<void> {
    // While a change is being made, this waits until the change is over.
    if (!this.ready || this.busy || this.core.plugins.current(slot)?.dataSet !== dataSet) return;
    this.goingBack = this.goingBack.then(() => this.fallBack(slot));
    await this.goingBack;
  }

  async stop(): Promise<void> {
    this.ready = false;
    await this.goingBack;
  }

  /** Tries the whole move on a copy, and changes nothing. */
  async plan(item: PluginPackage, replaces?: string): Promise<Plan> {
    return this.alone(async () => {
      const old = this.toReplace(item, replaces);
      const trial = `${item.manifest.id}~trial`;
      const plan: Plan = {
        slot: old.slot,
        from: old.package.manifest.id,
        to: item.manifest.id,
        moved: 0,
        left: [],
        jobs: await this.jobs(old),
      };
      await this.wipe(trial);
      let next: Loaded | undefined;
      try {
        next = await this.core.plugins.open({ ...item, slot: old.slot, dataSet: trial });
        if (this.isActive(plan.from)) Object.assign(plan, await this.copy(old, next));
        else if (holdsData(old.package.manifest.type)) {
          plan.unreadable = `${old.package.manifest.name} is not working, so its data cannot be moved. It is kept.`;
        }
      } finally {
        if (next) await this.core.plugins.close(next);
        await this.wipe(trial);
      }
      return plan;
    });
  }

  /**
   * Does what the owner agreed to. If anything goes wrong before the switch, the present plugin
   * simply carries on. Afterwards it is kept, with its data.
   */
  async replace(
    scope: Scope,
    item: PluginPackage,
    agreed: Plan,
    { stopJobs = false } = {},
  ): Promise<void> {
    await this.alone(async () => {
      const old = this.toReplace(item, agreed.from);
      if (agreed.to !== item.manifest.id) {
        throw new PluginFailure('invalid', 'The owner agreed to another plugin.');
      }
      await backUp(this.core.db, this.core.folder.backups, `replacing-${old.slot}`);
      const dataSet = `${item.manifest.id}~${randomBytes(4).toString('hex')}`;
      const next: Placed = { ...item, slot: old.slot, dataSet };
      try {
        await this.change(scope, old, next, stopJobs, async (opened) => {
          if (agreed.unreadable !== undefined) return;
          const { left } = await this.copy(old, opened);
          const shown = new Set(agreed.left.map(({ id }) => id));
          const more = left.filter(({ id }) => !shown.has(id));
          if (more.length > 0) {
            throw new PluginFailure(
              'failed',
              `Something else cannot be moved now: ${more[0]!.reason} Look at the plan again.`,
            );
          }
        });
      } catch (error) {
        if (!(await this.rows()).some((row) => row.dataSet === dataSet)) await this.wipe(dataSet);
        throw error;
      }
    });
  }

  /**
   * Goes back to the plugin used before, with its data as it was then. What was saved since stays
   * with the newer one, and doing this again goes forward to it.
   */
  async goBack(scope: Scope, slot: string, { stopJobs = false } = {}): Promise<void> {
    await this.alone(async () => {
      const old = this.core.plugins.current(slot);
      const [before] = await this.earlier(slot);
      if (!old || !before) {
        throw new PluginFailure('not_found', 'There is no earlier plugin to go back to.');
      }
      await this.change(scope, old, before, stopJobs);
    });
  }

  /** Those that can be gone back to, the last used first. */
  async kept(slot: string): Promise<{ pluginId: string; dataSet: string; at: string }[]> {
    return (await this.earlier(slot)).map(({ manifest, dataSet, at }) => ({
      pluginId: manifest.id,
      dataSet,
      at,
    }));
  }

  /** Deletes the data of a plugin that is not in use. This cannot be undone. */
  async forget(dataSet: string): Promise<void> {
    await this.alone(async () => {
      const row = (await this.rows()).find((one) => one.dataSet === dataSet);
      if (!row) return;
      if (row.state === 'active') throw new PluginFailure('not_allowed', 'This is in use.');
      await this.core.db.deleteFrom('activations').where('seq', '=', row.seq).execute();
      await this.wipe(dataSet);
    });
  }

  /** Why the product itself chose the plugin in a slot, if it did. */
  async notes(): Promise<{ slot: string; note: string }[]> {
    const rows = await this.rows();
    return rows.flatMap(({ slot, note, state }) =>
      state === 'active' && note !== null ? [{ slot, note }] : [],
    );
  }

  /** The steps that a replacement and going back have in common. */
  private async change(
    scope: Scope,
    old: Loaded,
    next: Placed,
    stopJobs: boolean,
    fill?: (opened: Loaded) => Promise<void>,
  ): Promise<void> {
    const { plugins, activity, events, drain = 60_000 } = this.core;
    const { slot } = old;
    const release = await plugins.hold(slot, drain);
    try {
      await this.endJobs(old, stopJobs);
      const opened = await plugins.open(next);
      try {
        await fill?.(opened);
        await this.record(slot, next.manifest.id, opened.dataSet, null);
      } catch (error) {
        await plugins.close(opened);
        throw error;
      }
      plugins.swap(opened);
    } finally {
      release();
    }
    await plugins.close(old);
    const { name, id } = next.manifest;
    await activity.add(scope, {
      by:
        scope.userId === undefined
          ? { type: 'plugin', id: 'core' }
          : { type: 'user', id: scope.userId },
      pluginId: id,
      action: 'plugin.replace',
      summary: `Replaced ${old.package.manifest.name} with ${name}`,
      result: 'done',
      decidedBy: scope.userId === undefined ? 'default' : { userId: scope.userId },
    });
    for (const each of await this.scopes()) {
      events.emit(each, 'plugin.changed', { pluginId: id, state: 'active' });
    }
  }

  /** When a plugin fails, the last one that worked takes over, so that the product stays usable. */
  private async fallBack(slot: string): Promise<void> {
    const { plugins, log } = this.core;
    const broken = plugins.current(slot);
    const rows = await this.rows();
    const row = rows.find((one) => one.slot === slot && one.state === 'active');
    if (!row || (broken && this.isActive(row.pluginId))) return;
    const type = broken?.package.manifest.type ?? this.typeOf(slot);
    if (type === undefined || !singleTypes.includes(type) || ownerDecides.includes(type)) return;

    const name = broken?.package.manifest.name ?? row.pluginId;
    const original = this.core.packages.find(
      ({ manifest, bundled }) => bundled && manifest.type === type,
    );
    const choices: Placed[] = (await this.earlier(slot)).filter(({ worked }) => worked === 1);
    if (original && !rows.some(({ pluginId }) => pluginId === original.manifest.id)) {
      choices.push({ ...original, slot, dataSet: original.manifest.id });
    }
    for (const choice of choices) {
      try {
        const opened = await plugins.open(choice);
        const note = `${name} did not work, so ${choice.manifest.name} is in use again.`;
        await this.record(slot, choice.manifest.id, opened.dataSet, note);
        plugins.swap(opened);
        if (broken) await plugins.close(broken);
        log('warn', 'core', note);
        return;
      } catch (error) {
        log('error', 'core', `Could not go back to ${choice.manifest.name}`, {
          problem: toFailure(error).message,
        });
      }
    }
  }

  private async copy(from: Loaded, to: Loaded): Promise<Pick<Plan, 'moved' | 'left'>> {
    const total: Pick<Plan, 'moved' | 'left'> = { moved: 0, left: [] };
    if (!holdsData(from.package.manifest.type)) return total;
    const [older, newer] = [from, to].map(
      (loaded) => this.core.plugins.direct(loaded) as unknown as Movable<unknown>,
    ) as [Movable<unknown>, Movable<unknown>];
    for (const scope of await this.scopes()) {
      let given = 0;
      const counted = async function* () {
        for await (const item of older.export(scope)) {
          given++;
          yield item;
        }
      };
      const { moved, left } = await newer.import(scope, counted());
      if (moved + left.length !== given) {
        const { name } = to.package.manifest;
        throw new PluginFailure('failed', `${name} took only ${moved} of ${given} items.`);
      }
      total.moved += moved;
      total.left.push(...left);
    }
    return total;
  }

  private async jobs(old: Loaded): Promise<Job[]> {
    if (old.package.manifest.type !== 'framework' || !this.isActive(old.package.manifest.id)) {
      return [];
    }
    const framework = this.core.plugins.direct<'framework'>(old);
    const all = await Promise.all(
      (await this.scopes()).map((scope) => framework.unfinished(scope)),
    );
    return all.flat().map(({ job }) => job);
  }

  private async endJobs(old: Loaded, agreed: boolean): Promise<void> {
    const jobs = await this.jobs(old);
    if (jobs.length === 0) return;
    if (!agreed) {
      const one = jobs.length === 1;
      throw new PluginFailure(
        'invalid',
        `${jobs.length} ${one ? 'job is' : 'jobs are'} not finished. Finish or stop ${one ? 'it' : 'them'} first.`,
      );
    }
    const framework: Interfaces['framework'] = this.core.plugins.direct<'framework'>(old);
    for (const scope of await this.scopes()) {
      for (const { job } of await framework.unfinished(scope)) await framework.stop(scope, job.id);
    }
  }

  private toReplace(item: PluginPackage, replaces?: string): Loaded {
    const { id, type, name } = item.manifest;
    if (type === 'tools') {
      throw new PluginFailure('invalid', 'A tool is not replaced. Add the new one instead.');
    }
    const old = this.running().find(
      ({ package: { manifest } }) =>
        manifest.type === type &&
        (singleTypes.includes(type) || (replaces !== undefined && manifest.id === replaces)),
    );
    if (!old) throw new PluginFailure('not_found', `There is nothing for ${name} to replace.`);
    if (this.running().some((loaded) => loaded.package.manifest.id === id)) {
      throw new PluginFailure('invalid', `${name} is in use already.`);
    }
    if (replaces !== undefined && old.package.manifest.id !== replaces) {
      throw new PluginFailure(
        'invalid',
        'Another plugin is in use by now. Look at the plan again.',
      );
    }
    if (!this.package(id)) this.core.packages.push(item);
    return old;
  }

  private async earlier(slot: string): Promise<(Placed & Activation)[]> {
    const rows = await this.core.db
      .selectFrom('activations')
      .selectAll()
      .where((is) => is.and({ slot, state: 'kept' }))
      .orderBy('at', 'desc')
      .orderBy('seq', 'desc')
      .execute();
    return rows.flatMap((row) => {
      const found = this.package(row.pluginId);
      return found ? [{ ...row, ...found }] : [];
    });
  }

  private async record(slot: string, pluginId: string, dataSet: string, note: string | null) {
    await activate(this.core.db, { slot, pluginId, dataSet, note, worked: 1 });
  }

  private async insert(row: Omit<Activation, 'seq' | 'at' | 'note'>) {
    await this.core.db
      .insertInto('activations')
      .values({ ...row, note: null, at: new Date().toISOString() })
      .execute();
  }

  private async update({ seq }: Activation, change: Partial<Activation>) {
    await this.core.db.updateTable('activations').set(change).where('seq', '=', seq).execute();
  }

  private rows(): Promise<Activation[]> {
    return this.core.db.selectFrom('activations').selectAll().orderBy('seq').execute();
  }

  private running(): Loaded[] {
    return this.core.plugins.live();
  }

  private isActive(pluginId: string): boolean {
    const found = this.core.plugins.status().find(({ id }) => id === pluginId);
    return found?.state === 'active' || (found?.type === 'tools' && found.state === 'installed');
  }

  private package(id: string): PluginPackage | undefined {
    return this.core.packages.find(({ manifest }) => manifest.id === id);
  }

  private typeOf(slot: string): PluginType | undefined {
    return singleTypes.find((type) => type === slot);
  }

  /** One for each workspace that has anything in it. */
  private async scopes(): Promise<Scope[]> {
    const { db, scopes } = this.core;
    const tables = ['dataVersions', 'chats', 'settings', 'secrets', 'options'] as const;
    const found = new Set<Id>();
    for (const table of tables) {
      const rows = await db.selectFrom(table).select('workspaceId').distinct().execute();
      rows.forEach(({ workspaceId }) => found.add(workspaceId));
    }
    found.delete(everywhere);
    return [...found].map((workspaceId) => scopes.make({ workspaceId }));
  }

  private async wipe(dataSet: string): Promise<void> {
    for (const table of ['records', 'dataVersions'] as const) {
      await this.core.db.deleteFrom(table).where('pluginId', '=', dataSet).execute();
    }
    await rm(join(this.core.folder.pluginData, dataSet), { recursive: true, force: true });
  }

  private async alone<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new PluginFailure('unavailable', 'Another plugin is being changed.');
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
      for (const { slot, dataSet, package: item } of this.running()) {
        if (!this.isActive(item.manifest.id)) void this.failed(slot, dataSet);
      }
    }
  }
}
