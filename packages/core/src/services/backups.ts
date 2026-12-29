import { basename, join } from 'node:path';
import {
  type BackupSettings,
  type Backups as View,
  PluginFailure,
  type Scope,
} from '@netrobot/contracts';
import type { ActivityLog } from '../data/activity.js';
import type { Database } from '../data/database.js';
import type { DataFolder } from '../data/folder.js';
import { everywhere, getOption, setOption } from '../data/options.js';
import { prune, snapshot, snapshots } from '../data/snapshot.js';
import type { Scopes } from './scopes.js';

export interface BackupsOptions {
  db: Database;
  folder: DataFolder;
  scopes: Scopes;
  activity: ActivityLog;
  /** Says it where the person will see it. */
  tell: (text: string, key: string) => Promise<void>;
}

const option = 'backups';
type Kept = { every: BackupSettings['every']; to: string; keep: number };
const lastOption = 'backups.last';
const every = { day: 24 * 60 * 60_000, week: 7 * 24 * 60 * 60_000 };
type Last = { at: string; problem?: string };

/** Backups the owner makes, or has made on a schedule. A new installation makes none. */
export class BackupService {
  private running: Promise<unknown> | undefined;

  constructor(private readonly options: BackupsOptions) {}

  private async settings(): Promise<BackupSettings> {
    const saved = await getOption<Kept>(this.options.db, everywhere, option);
    return { every: 'off', to: this.options.folder.backups, keep: 5, ...saved };
  }

  async view(scope: Scope): Promise<View> {
    this.person(scope);
    const settings = await this.settings();
    const last = await getOption<Last>(this.options.db, everywhere, lastOption);
    return {
      ...settings,
      found: await snapshots(settings.to, this.options.folder.name),
      ...(last && { last }),
    };
  }

  async set(scope: Scope, settings: BackupSettings): Promise<void> {
    this.person(scope);
    const to = settings.to.trim() || this.options.folder.backups;
    const keep = Math.max(1, Math.min(100, Math.round(settings.keep) || 5));
    await setOption(this.options.db, everywhere, option, { every: settings.every, to, keep });
  }

  /** "Back up now". */
  async now(scope: Scope): Promise<string> {
    this.person(scope);
    return this.make();
  }

  /** The full path of one that was listed. */
  async path(scope: Scope, file: string): Promise<string> {
    this.person(scope);
    const { to } = await this.settings();
    if (!(await snapshots(to, this.options.folder.name)).includes(basename(file))) {
      throw new PluginFailure('not_found', 'That backup is not there.');
    }
    return join(to, basename(file));
  }

  /** Makes one if it is time. */
  async tick(): Promise<void> {
    const settings = await this.settings();
    if (settings.every === 'off' || this.running) return;
    const last = await getOption<Last>(this.options.db, everywhere, lastOption);
    // One that failed is tried again after an hour.
    const wait = last?.problem ? 60 * 60_000 : every[settings.every];
    if (last && Date.now() - Date.parse(last.at) < wait) return;
    await this.make().catch(() => undefined);
  }

  private async make(): Promise<string> {
    const settings = await this.settings();
    const work = (async () => {
      const at = new Date().toISOString();
      try {
        const path = await snapshot(this.options.db, this.options.folder, settings.to);
        await prune(settings.to, this.options.folder.name, settings.keep);
        await setOption(this.options.db, everywhere, lastOption, { at });
        await this.record(`Backed up to ${path}`, 'done');
        return basename(path);
      } catch (error) {
        const problem = (error as Error).message;
        await setOption(this.options.db, everywhere, lastOption, { at, problem });
        await this.record(`Could not back up: ${problem}`, 'failed');
        await this.options.tell(`A backup did not work: ${problem}`, `backup/${at}`);
        throw new PluginFailure('failed', `The backup did not work: ${problem}`);
      }
    })();
    this.running = work.finally(() => (this.running = undefined)).catch(() => undefined);
    return work;
  }

  private record(summary: string, result: 'done' | 'failed') {
    const scope = this.options.scopes.make({ workspaceId: 'home' });
    return this.options.activity.add(scope, {
      by: { type: 'user', id: 'owner' },
      action: 'backup.made',
      summary,
      result,
      decidedBy: 'default',
    });
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can see or make backups.');
    }
  }
}
