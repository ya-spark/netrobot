import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type Effect,
  type Id,
  type Manifest,
  manifestFile,
  PluginFailure,
  type Scope,
  type ToolServer,
  toFailure,
  type ToolEffect,
  type Tools,
} from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import type { Secrets } from '../data/secrets.js';
import { type PluginPackage, readPackage } from '../packages.js';
import type { Plugins } from '../plugins.js';
import type { Scopes } from './scopes.js';

/** What the owner gives to add an MCP server: a command to run here, or an address. */
export type NewServer = { name: string } & ({ command: string; args: string[] } | { url: string });

export interface ConnectionsOptions {
  db: Database;
  scopes: Scopes;
  secrets: Secrets;
  /** Where added servers are kept. */
  folder: string;
  packages: PluginPackage[];
  plugins: () => Plugins;
}

const signInName = (signInId: Id) => `signin:${signInId}`;
const effectsFile = 'effects.json';
const addedBy = 'Added by you';

/** The MCP servers the owner adds, and the accounts they are signed in to. */
export class Connections {
  constructor(private readonly options: ConnectionsOptions) {}

  async add(scope: Scope, server: NewServer): Promise<string> {
    this.person(scope);
    const { folder, packages, plugins } = this.options;
    const name = server.name.trim();
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 30) || 'server';
    let id = base;
    for (let n = 2; packages.some(({ manifest }) => manifest.id === id); n++) id = `${base}-${n}`;
    const web = 'url' in server;
    const manifest: Manifest = {
      id,
      type: 'tools',
      name,
      description: web ? server.url : [server.command, ...server.args].join(' '),
      author: { name: addedBy },
      version: '1.0.0',
      netrobot: '>=0.0.0',
      interface: 1,
      entry: {
        mcp: web ? { url: server.url } : { command: server.command, args: server.args },
      },
      permissions: web ? { network: [new URL(server.url).host] } : { commands: [server.command] },
      dataVersion: 1,
    };
    const home = join(folder, 'tools', id);
    await mkdir(home, { recursive: true });
    await writeFile(join(home, manifestFile), JSON.stringify(manifest, null, 2));
    const item = await readPackage(home, { bundled: false, version: '0.0.0' });
    if (!('manifest' in item)) {
      await rm(home, { recursive: true, force: true });
      throw new PluginFailure('invalid', item.problems.join(' '));
    }
    packages.push(item);
    plugins().add(item);
    return id;
  }

  /** Only what the owner added can be removed. */
  async remove(scope: Scope, id: string): Promise<void> {
    const workspaceId = this.person(scope);
    const { db, folder, packages, plugins, secrets } = this.options;
    const at = packages.findIndex(
      ({ manifest, bundled }) => !bundled && manifest.type === 'tools' && manifest.id === id,
    );
    if (at === -1) throw new PluginFailure('not_found', 'That server was not added by you.');
    await plugins().remove(id);
    packages.splice(at, 1);
    await rm(join(folder, 'tools', id), { recursive: true, force: true });
    await db.deleteFrom('activations').where('pluginId', '=', id).execute();
    for (const name of await secrets.names({ workspaceId, pluginId: id })) {
      await secrets.delete({ workspaceId, pluginId: id, name });
    }
  }

  /** Every tool server, with what it offers. Listing starts it. */
  async list(scope: Scope): Promise<ToolServer[]> {
    this.person(scope);
    const found: ToolServer[] = [];
    for (const { manifest, bundled } of this.options.packages) {
      if (manifest.type !== 'tools') continue;
      const { id, name, description } = manifest;
      const server: ToolServer = { id, name, description, added: !bundled, tools: [] };
      try {
        const tools: Tools = await this.options.plugins().use('tools', id);
        const said = bundled ? {} : await this.said(id);
        server.tools = (await tools.list()).map(({ name, description }) => ({
          name,
          description,
          ...(said[name] && { effect: said[name] }),
        }));
      } catch (error) {
        server.problem = toFailure(error).message;
      }
      found.push(server);
    }
    return found;
  }

  /**
   * What the core takes a tool to do. A tool's own word is only a claim. One that came with
   * NetroBot asks a person unless a rule covers it. For one the owner added, the owner says.
   */
  async effect(pluginId: string, tool: string): Promise<Effect> {
    const found = this.options.packages.find(({ manifest }) => manifest.id === pluginId);
    // Claiming to be added by the owner can only make a package's tools stricter.
    if (found?.manifest.author.name !== addedBy) return 'run';
    return (await this.said(pluginId))[tool] ?? 'erase';
  }

  async setEffect(scope: Scope, id: string, tool: string, effect: ToolEffect): Promise<void> {
    this.person(scope);
    const { packages, folder } = this.options;
    if (!packages.some(({ manifest, bundled }) => !bundled && manifest.id === id)) {
      throw new PluginFailure('not_found', 'That server was not added by you.');
    }
    const said = { ...(await this.said(id)), [tool]: effect };
    await writeFile(join(folder, 'tools', id, effectsFile), JSON.stringify(said, null, 2));
  }

  private async said(id: string): Promise<Record<string, ToolEffect>> {
    const file = join(this.options.folder, 'tools', id, effectsFile);
    const text = await readFile(file, 'utf8').catch(() => '{}');
    return JSON.parse(text) as Record<string, ToolEffect>;
  }

  /** Keeps an account's keys, encrypted. A gateway refers to them by the id given back. */
  async signIn(scope: Scope, pluginId: string, values: Record<string, string>): Promise<Id> {
    const workspaceId = this.person(scope);
    const signInId = randomUUID();
    await this.options.secrets.set(
      { workspaceId, pluginId, name: signInName(signInId) },
      JSON.stringify(values),
    );
    return signInId;
  }

  /** For starting a copy of a server with one account. */
  async keys(pluginId: string, signInId: Id): Promise<Record<string, string>> {
    const place = { workspaceId: 'home', pluginId, name: signInName(signInId) };
    const saved = await this.options.secrets.get(place);
    if (saved === undefined) {
      throw new PluginFailure('not_found', 'That account is no longer signed in.');
    }
    return JSON.parse(saved) as Record<string, string>;
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'A person must change what is connected.');
    }
    return workspaceId;
  }
}
