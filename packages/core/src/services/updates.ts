import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PluginFailure, type Scope } from '@netrobot/contracts';
import type { UpdateState } from '@netrobot/contracts/api';
import semver from 'semver';
import { type Database, goBackTo } from '../data/database.js';
import { migrations } from '../netrobot-data/migrations/index.js';
import type { DataFolder } from '../data/folder.js';
import { everywhere, getOption, setOption } from '../data/options.js';
import { snapshot } from '../data/snapshot.js';
import type { PluginPackage } from '../packages.js';
import type { Scopes } from './scopes.js';

const releases = 'https://api.github.com/repos/ya-spark/netrobot/releases?per_page=20';
const day = 24 * 60 * 60_000;

/** Where the downloads and the choice of version live: with the program, not with the data. */
export interface Installed {
  /** The folder that holds other versions and `current.json`. */
  versions: string;
  /** The name of this computer's download, such as "linux-x64". */
  platform: string;
}

interface Release {
  tag_name: string;
  prerelease: boolean;
  draft: boolean;
  assets: { name: string; browser_download_url: string }[];
}

export interface UpdatesOptions {
  db: Database;
  folder: DataFolder;
  scopes: Scopes;
  packages: PluginPackage[];
  version: string;
  /** Without it, NetroBot was not installed from a download, and only says what is new. */
  installed?: Installed;
}

type Choices = { check: boolean; channel: 'stable' | 'beta' };
/** Read by the launcher each time it starts. */
export type Current = { version?: string; previous?: string; backup?: string };

const option = 'updates';
const bad = (message: string) => new PluginFailure('failed', message);

/** Looks for new versions on GitHub, and installs one only when the owner says so. */
export class Updates {
  /** The version of the runtime in the newest release. */
  private runtime: { release: string; version: string } | undefined;
  private found: { at: number; release?: Release } | undefined;

  constructor(private readonly options: UpdatesOptions) {}

  private async choices(): Promise<Choices> {
    const saved = await getOption<Choices>(this.options.db, everywhere, option);
    return { check: true, channel: 'stable', ...saved };
  }

  async set(scope: Scope, choices: Choices): Promise<void> {
    this.person(scope);
    await setOption(this.options.db, everywhere, option, choices);
    this.found = undefined;
  }

  async state(scope: Scope): Promise<UpdateState> {
    this.person(scope);
    const choices = await this.choices();
    const current = await this.current();
    const state: UpdateState = {
      ...choices,
      version: this.options.version,
      canInstall: this.options.installed !== undefined,
      ...(current.previous !== undefined && { previous: current.previous }),
      // Set once a version is in place and waits for NetroBot to be opened again.
      ...(current.version !== undefined &&
        current.version !== this.options.version && { restart: true }),
      breaks: [],
    };
    if (!choices.check) return state;
    try {
      const release = await this.newest(choices.channel);
      if (!release) return state;
      const next = semver.clean(release.tag_name)!;
      return { ...state, newer: next, breaks: await this.breaks(release) };
    } catch (error) {
      return { ...state, problem: (error as Error).message };
    }
  }

  /** Downloads it, checks it, backs everything up, and makes it the one that starts next. */
  async install(scope: Scope, version: string, anyway = false): Promise<void> {
    this.person(scope);
    const { installed, db, folder } = this.options;
    if (!installed) throw bad('This copy of NetroBot is updated the way it was installed.');
    const release = await this.newest((await this.choices()).channel);
    if (!release || semver.clean(release.tag_name) !== version) {
      throw bad('That version is not the newest any more. Look again.');
    }
    const breaks = await this.breaks(release);
    if (breaks.length > 0 && !anyway) {
      throw bad(`These plugins would stop working: ${breaks.join(', ')}.`);
    }
    const kind = installed.platform.startsWith('windows') ? 'zip' : 'tar.gz';
    const wanted = `netrobot-${installed.platform}.${kind}`;
    const sums = (await this.download(release, 'SHA256SUMS')).toString('utf8');
    const expected = sums
      .split('\n')
      .map((line) => line.trim().split(/\s+\*?/))
      .find(([, file]) => file === wanted)?.[0];
    const bytes = await this.download(release, wanted);
    if (!expected || createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw bad('The download does not match what was published. Nothing was changed.');
    }
    const temp = join(installed.versions, `.new-${randomUUID()}`);
    try {
      await mkdir(temp, { recursive: true });
      const archive = join(temp, wanted);
      await writeFile(archive, bytes);
      // `tar` is part of Windows too, and opens both kinds there.
      await promisify(execFile)('tar', ['-xf', archive, '-C', temp]);
      const target = join(installed.versions, version);
      await rm(target, { recursive: true, force: true });
      await rename(join(temp, 'netrobot'), target);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
    const backup = await snapshot(db, folder, folder.backups);
    const previous = (await this.current()).version ?? this.options.version;
    await this.save({ version, previous, backup });
  }

  /**
   * Back to the version before. The data is converted back first, and nothing made since the
   * update is lost. Takes effect when NetroBot is opened again, which has to be at once.
   */
  async goBack(scope: Scope): Promise<void> {
    this.person(scope);
    const { installed, db } = this.options;
    const current = await this.current();
    if (!installed || current.previous === undefined) throw bad('There is nothing to go back to.');
    const list = join(installed.versions, current.previous, 'migrations.json');
    const own = new URL('../../../../migrations.json', import.meta.url);
    const target = await readFile(list, 'utf8')
      .catch(() => readFile(own, 'utf8'))
      .then((text) => JSON.parse(text) as string[]);
    if (target.length === 0) throw bad('The version before cannot be found.');
    await goBackTo(db, target, migrations);
    await this.save({ version: current.previous });
  }

  /** The added plugins that do not work with the runtime inside a release. */
  private async breaks(release: Release): Promise<string[]> {
    if (!this.options.packages.some(({ bundled }) => !bundled)) return [];
    if (this.runtime?.release !== release.tag_name) {
      const version = (await this.download(release, 'RUNTIME_VERSION')).toString('utf8').trim();
      this.runtime = { release: release.tag_name, version };
    }
    const { version } = this.runtime;
    return this.options.packages
      .filter(
        ({ bundled, manifest }) =>
          !bundled && !semver.satisfies(version, manifest.runtime, { includePrerelease: true }),
      )
      .map(({ manifest }) => manifest.name);
  }

  private async newest(channel: Choices['channel']): Promise<Release | undefined> {
    if (!this.found || Date.now() - this.found.at > day) {
      // Nothing about the person or their use is sent.
      const response = await fetch(releases, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'NetroBot' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw bad('Could not ask GitHub for new versions.');
      const list = (await response.json()) as Release[];
      const release = list
        .filter((one) => !one.draft && (channel === 'beta' || !one.prerelease))
        .filter((one) => semver.clean(one.tag_name))
        .sort((a, b) => semver.rcompare(a.tag_name, b.tag_name))[0];
      this.found = { at: Date.now(), ...(release && { release }) };
    }
    const { release } = this.found;
    const next = release && semver.clean(release.tag_name);
    return next && semver.gt(next, this.options.version) ? release : undefined;
  }

  private async download(release: Release, name: string): Promise<Buffer> {
    const asset = release.assets.find((one) => one.name === name);
    if (!asset) throw bad(`The new version has no "${name}" yet. Try again later.`);
    const response = await fetch(asset.browser_download_url, {
      headers: { 'user-agent': 'NetroBot' },
      signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!response.ok) throw bad('The download did not work.');
    return Buffer.from(await response.arrayBuffer());
  }

  private async current(): Promise<Current> {
    const { installed } = this.options;
    if (!installed) return {};
    return readFile(join(installed.versions, 'current.json'), 'utf8')
      .then((text) => JSON.parse(text) as Current)
      .catch(() => ({}));
  }

  private async save(current: Current): Promise<void> {
    const { versions } = this.options.installed!;
    await mkdir(versions, { recursive: true });
    await writeFile(join(versions, 'current.json'), JSON.stringify(current));
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can update NetroBot.');
    }
  }
}
