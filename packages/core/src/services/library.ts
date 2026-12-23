import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import {
  type Id,
  type Json,
  manifestFile,
  PluginFailure,
  type PluginPreview,
  type PluginShelf,
  type Scope,
  singleTypes,
} from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import type { DataFolder } from '../data/folder.js';
import { everywhere, setOption } from '../data/options.js';
import type { Secrets } from '../data/secrets.js';
import { type PluginPackage, readPackage } from '../packages.js';
import type { Plugins } from '../plugins.js';
import { offOption, turnedOff } from '../recovery.js';
import type { Replacer } from '../replacer.js';
import type { Scopes } from './scopes.js';
import { filesAt, folderWith, unzip } from './skills.js';

export interface LibraryOptions {
  db: Database;
  scopes: Scopes;
  folder: DataFolder;
  secrets: Secrets;
  packages: PluginPackage[];
  plugins: () => Plugins;
  replacer: () => Replacer;
  /** Whether this is the owner's password. */
  password: (typed: string) => Promise<boolean>;
  version: string;
}

/** These protect everything else, so replacing one needs the password again. */
const guards = ['accounts', 'safety'];
const incoming = '.incoming';

const bad = (message: string) => new PluginFailure('invalid', message);

/** Adds, removes and brings back plugins. Only a signed-in person does any of it. */
export class Library {
  /** What has been read and shown, waiting for the person to say yes. */
  private readonly read_ = new Map<string, PluginPackage>();

  constructor(private readonly options: LibraryOptions) {}

  fromFile(scope: Scope, bytes: Uint8Array): Promise<PluginPreview> {
    this.person(scope);
    if (bytes.length > 5 * 1024 * 1024) throw bad('That file is too large.');
    return this.read(scope, folderWith(unzip(bytes), manifestFile));
  }

  async fromLink(scope: Scope, link: string): Promise<PluginPreview> {
    this.person(scope);
    return this.read(scope, await filesAt(link, manifestFile));
  }

  /** Installs what was read. For a type with one plugin, it replaces the one in use. */
  async add(scope: Scope, token: string, password?: string): Promise<void> {
    this.person(scope);
    const item = this.read_.get(token);
    if (!item) throw bad('Read the plugin again before adding it.');
    const { id, type } = item.manifest;
    if (guards.includes(type) && !(await this.options.password(password ?? ''))) {
      throw new PluginFailure('not_allowed', 'Type your password to replace this one.');
    }
    this.refuseIfHere(id);
    const home = join(this.options.folder.plugins, type, id);
    await rm(home, { recursive: true, force: true });
    await mkdir(dirname(home), { recursive: true });
    await rename(item.folder, home);
    this.read_.delete(token);
    const placed = { ...item, folder: home };
    this.options.packages.push(placed);
    try {
      if (singleTypes.includes(type)) {
        const replacer = this.options.replacer();
        await replacer.replace(scope, placed, await replacer.plan(placed));
      } else await this.options.plugins().add(placed);
    } catch (error) {
      this.drop(id);
      await rm(home, { recursive: true, force: true });
      throw error;
    }
  }

  /** Takes a plugin away. One that came with NetroBot is switched off, and can come back. */
  async remove(scope: Scope, id: string, { data = false } = {}): Promise<void> {
    this.person(scope);
    const item = this.find(id);
    const { type, name } = item.manifest;
    const running = this.options.plugins().live();
    const inUse = running.some((loaded) => loaded.package.manifest.id === id);
    if (inUse && singleTypes.includes(type)) {
      throw bad(`NetroBot needs ${name}. Add its replacement first.`);
    }
    if (type === 'models') {
      const agents = await this.options.plugins().use('agents');
      const users = (await agents.list(scope)).filter((agent) => agent.model?.pluginId === id);
      if (users.length > 0) {
        const names = users.map((agent) => agent.name).join(', ');
        throw bad(`${names} uses ${name}. Choose another AI model for it first.`);
      }
    }
    await this.options.plugins().remove(id);
    const { db, folder, secrets } = this.options;
    if (item.bundled) {
      await setOption(db, everywhere, offOption, [...new Set([...(await turnedOff(db)), id])]);
    } else {
      this.drop(id);
      await rm(join(folder.plugins, type, id), { recursive: true, force: true });
    }
    await db.deleteFrom('activations').where('pluginId', '=', id).execute();
    if (data) {
      for (const table of ['records', 'dataVersions', 'settings'] as const) {
        await db.deleteFrom(table).where('pluginId', '=', id).execute();
      }
      const place = { workspaceId: scope.workspaceId, pluginId: id };
      for (const saved of await secrets.names(place)) {
        await secrets.delete({ ...place, name: saved });
      }
      await rm(join(folder.pluginData, id), { recursive: true, force: true });
    }
  }

  async bringBack(scope: Scope, id: string): Promise<void> {
    this.person(scope);
    const item = this.find(id);
    const { db, plugins } = this.options;
    const others = (await turnedOff(db)).filter((one) => one !== id);
    await setOption(db, everywhere, offOption, others);
    if (!singleTypes.includes(item.manifest.type)) await plugins().add(item);
  }

  /** Goes back to the plugin used before, for a type that has one. */
  async goBack(scope: Scope, slot: string, password?: string): Promise<void> {
    this.person(scope);
    if (guards.includes(slot) && !(await this.options.password(password ?? ''))) {
      throw new PluginFailure('not_allowed', 'Type your password to change this one.');
    }
    await this.options.replacer().goBack(scope, slot);
  }

  /** What was switched off, and where there is something to go back to. */
  async shelf(scope: Scope): Promise<PluginShelf> {
    this.person(scope);
    const hidden = await turnedOff(this.options.db);
    const removed = this.options.packages
      .filter(({ manifest }) => hidden.includes(manifest.id))
      .map(({ manifest: { id, name, type } }) => ({ id, name, type }));
    const back: PluginShelf['back'] = [];
    for (const slot of singleTypes) {
      const [before] = await this.options.replacer().kept(slot);
      if (!before) continue;
      const name = this.find(before.pluginId).manifest.name;
      back.push({ slot, name });
    }
    return { removed, back };
  }

  /** Writes what was sent into a waiting folder, and checks it without running any of it. */
  private async read(scope: Scope, files: Map<string, Uint8Array>): Promise<PluginPreview> {
    const token = randomBytes(12).toString('hex');
    const root = join(this.options.folder.plugins, incoming);
    // Only the newest is kept waiting.
    await rm(root, { recursive: true, force: true });
    this.read_.clear();
    const folder = resolve(root, token);
    for (const [path, bytes] of files) {
      const to = resolve(folder, path);
      if (!to.startsWith(folder + sep)) throw bad('This tries to write outside its own folder.');
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, bytes);
    }
    const item = await readPackage(folder, { bundled: false, version: this.options.version });
    if (!('manifest' in item)) throw bad(item.problems.join(' '));
    const { id, type, name, description, author, version, permissions } = item.manifest;
    this.refuseIfHere(id);
    this.read_.set(token, item);

    const single = singleTypes.includes(type);
    const current = single
      ? this.options
          .plugins()
          .live()
          .find(({ package: p }) => p.manifest.type === type)
      : undefined;
    let left: string[] = [];
    if (current) {
      // Tried on a copy of the data, which changes nothing.
      this.options.packages.push(item);
      try {
        const plan = await this.options.replacer().plan(item);
        left = plan.unreadable ? [plan.unreadable] : plan.left.map(({ reason }) => reason);
      } finally {
        this.drop(id);
      }
    }
    return {
      token,
      id,
      type,
      name,
      description,
      author: author.name,
      version,
      access: permissions as Json,
      ...(current && { replaces: current.package.manifest.name }),
      left,
      needsPassword: guards.includes(type),
    };
  }

  private refuseIfHere(id: Id): void {
    if (this.options.packages.some(({ manifest }) => manifest.id === id)) {
      throw bad('A plugin with this name is installed already. Delete it first.');
    }
  }

  private find(id: string): PluginPackage {
    const found = this.options.packages.find(({ manifest }) => manifest.id === id);
    if (!found) throw new PluginFailure('not_found', 'That plugin does not exist.');
    return found;
  }

  private drop(id: string): void {
    const at = this.options.packages.findIndex(
      ({ manifest, bundled }) => !bundled && manifest.id === id,
    );
    if (at >= 0) this.options.packages.splice(at, 1);
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can add or remove plugins.');
    }
  }
}
