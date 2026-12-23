import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
const clientName = 'client';
/** How long a person has to finish signing in. */
const signInTime = 10 * 60 * 1000;

interface Client {
  id: string;
  secret: string;
}

interface Tokens {
  oauth: { refresh: string; access: string; expires: number };
}

interface Pending {
  scope: Scope;
  pluginId: string;
  verifier: string;
  redirectUri: string;
  gatewayId?: Id;
  until: number;
}

/** The MCP servers the owner adds, and the accounts they are signed in to. */
export class Connections {
  private readonly pending = new Map<string, Pending>();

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
    await plugins().add(item);
    return id;
  }

  /** Only what the owner added can be removed. */
  async remove(scope: Scope, id: string): Promise<void> {
    const workspaceId = this.person(scope);
    const { db, folder, packages, plugins, secrets } = this.options;
    const at = packages.findIndex((item) => byOwner(item) && item.manifest.id === id);
    if (at === -1) throw new PluginFailure('not_found', 'That server was not added by you.');
    // So that another server of the same name is not given to agents by itself.
    const gateways = await plugins().use('gateways');
    for (const gateway of await gateways.list(scope)) {
      const tools = gateway.tools.filter(({ pluginId }) => pluginId !== id);
      if (tools.length < gateway.tools.length) await gateways.save(scope, { ...gateway, tools });
    }
    await plugins().remove(id);
    packages.splice(at, 1);
    await rm(join(folder, 'tools', id), { recursive: true, force: true });
    await db.deleteFrom('activations').where('pluginId', '=', id).execute();
    for (const name of await secrets.names({ workspaceId, pluginId: id })) {
      await secrets.delete({ workspaceId, pluginId: id, name });
    }
  }

  /** Every MCP server and tool pack, with what it offers. Listing starts it. */
  async list(scope: Scope): Promise<ToolServer[]> {
    this.person(scope);
    const found: ToolServer[] = [];
    const on = new Set(
      this.options
        .plugins()
        .status()
        .map((status) => status.id),
    );
    for (const item of this.options.packages) {
      const { manifest, bundled } = item;
      if (manifest.type !== 'tools' || !on.has(manifest.id)) continue;
      const { id, name, description } = manifest;
      const server: ToolServer = { id, name, description, added: byOwner(item), tools: [] };
      const spec = bundled ? manifest.signIn : undefined;
      if (spec) {
        const place = { workspaceId: scope.workspaceId, pluginId: id };
        const kept = await this.options.secrets.names(place);
        const { setupUrl } = 'oauth' in spec ? spec.oauth : spec.key;
        server.signIn = {
          kind: 'oauth' in spec ? 'oauth' : 'key',
          hasKey: kept.includes(clientName),
          connected: kept.some((name) => name.startsWith(signInName(''))),
          ...(setupUrl && { setupUrl }),
        };
      }
      if (spec && 'oauth' in spec) {
        // It cannot be started before someone has signed in.
        server.tools = Object.keys(manifest.tools ?? {}).map((name) => ({
          name,
          description: '',
        }));
        found.push(server);
        continue;
      }
      try {
        const tools: Tools = await this.options.plugins().use('tools', id);
        const said = !server.added ? {} : await this.said(id);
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

  /** Whether an account is connected. Unlike the list, this starts nothing. */
  async signedIn(scope: Scope, pluginId: string): Promise<boolean> {
    const workspaceId = this.person(scope);
    const kept = await this.options.secrets.names({ workspaceId, pluginId });
    return kept.some((name) => name.startsWith(signInName('')));
  }

  /**
   * What the core takes a tool to do. A tool's own word is only a claim. One that came with
   * NetroBot asks a person unless a rule covers it. For one the owner added, the owner says.
   */
  async effect(pluginId: string, tool: string): Promise<Effect> {
    const found = this.options.packages.find(({ manifest }) => manifest.id === pluginId);
    const facts = found?.bundled ? found.manifest.tools?.[tool] : undefined;
    if (facts) return facts.effect;
    // Claiming to be added by the owner can only make a package's tools stricter.
    if (found?.manifest.author.name !== addedBy) return 'run';
    return (await this.said(pluginId))[tool] ?? 'erase';
  }

  untrusted(pluginId: string, tool: string): boolean {
    const found = this.options.packages.find(({ manifest }) => manifest.id === pluginId);
    return found?.bundled === true && found.manifest.tools?.[tool]?.untrusted === true;
  }

  /** Who a call goes to, as far as its arguments say. A rule can be kept to these. */
  targets(pluginId: string, tool: string, input: unknown): Record<string, string[]> {
    const found = this.options.packages.find(({ manifest }) => manifest.id === pluginId);
    const spec = found?.bundled ? found.manifest.tools?.[tool]?.recipients : undefined;
    if (!spec) return {};
    const given = (typeof input === 'object' && input !== null ? input : {}) as Record<
      string,
      unknown
    >;
    const set = (name: string) => {
      const value = given[name];
      return Array.isArray(value) ? value.length > 0 : Boolean(value);
    };
    const recipient = [
      ...new Set(
        spec.from
          .flatMap((name) => [given[name]].flat())
          .filter((value) => typeof value === 'string' && value !== '')
          .map((value) => (value as string).trim().toLowerCase()),
      ),
    ].sort();
    const chosenByTool =
      (spec.needs ?? []).some((name) => !set(name)) || (spec.unless ?? []).some(set);
    if (!chosenByTool) return recipient.length > 0 ? { recipient } : {};
    // Who else gets it is not known, so no rule about people can cover it. Those named are
    // still listed, for rules that refuse them.
    const message = (spec.other ?? [])
      .map((name) => given[name])
      .filter((value) => typeof value === 'string') as string[];
    return {
      ...(recipient.length > 0 && { recipient }),
      message: message.length > 0 ? message : ['unknown'],
    };
  }

  async setEffect(scope: Scope, id: string, tool: string, effect: ToolEffect): Promise<void> {
    this.person(scope);
    const { packages, folder } = this.options;
    if (!packages.some((item) => byOwner(item) && item.manifest.id === id)) {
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

  /** Takes the key file the owner made with the provider. */
  async setClient(scope: Scope, pluginId: string, file: string): Promise<void> {
    const workspaceId = this.person(scope);
    this.spec(pluginId);
    let found:
      { client_id?: unknown; client_secret?: unknown; redirect_uris?: unknown } | undefined;
    let web = false;
    try {
      const read = JSON.parse(file) as { installed?: typeof found; web?: typeof found };
      found = read.installed ?? read.web;
      web = read.installed === undefined;
    } catch {
      found = undefined;
    }
    if (typeof found?.client_id !== 'string' || typeof found.client_secret !== 'string') {
      throw new PluginFailure('invalid', 'That is not the key file. It is a small .json file.');
    }
    // One for a website works only if its owner listed this very address with the provider.
    if (web && !JSON.stringify(found.redirect_uris ?? []).includes('/api/oauth/callback"')) {
      throw new PluginFailure(
        'invalid',
        'That key is for a website, so signing in with it would fail. Make one of the type "Desktop app".',
      );
    }
    const client: Client = { id: found.client_id, secret: found.client_secret };
    await this.options.secrets.set(
      { workspaceId, pluginId, name: clientName },
      JSON.stringify(client),
    );
  }

  /**
   * The address of the provider's sign-in page, which sends the person back to `redirectUri`. The
   * account goes to one gateway, or to every one with these tools if none is named.
   */
  async authorize(
    scope: Scope,
    pluginId: string,
    redirectUri: string,
    gatewayId?: Id,
  ): Promise<string> {
    this.person(scope);
    const spec = this.spec(pluginId);
    const client = await this.client(scope.workspaceId, pluginId);
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    for (const [key, { until }] of this.pending) {
      if (until < Date.now()) this.pending.delete(key);
    }
    this.pending.set(state, {
      scope,
      pluginId,
      verifier,
      redirectUri,
      ...(gatewayId !== undefined && { gatewayId }),
      until: Date.now() + signInTime,
    });
    const url = new URL(spec.authorizeUrl);
    const query = {
      ...spec.params,
      client_id: client.id,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: spec.scopes.join(' '),
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    };
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return url.href;
  }

  /**
   * The provider's answer. Only a sign-in that a person started here is accepted, and only once.
   * The account goes into its gateway, which is made if there is none.
   */
  async finish(state: string, code: string): Promise<void> {
    const pending = this.pending.get(state);
    this.pending.delete(state);
    if (!pending || pending.until < Date.now()) {
      throw new PluginFailure('not_allowed', 'This sign-in ran out. Start it again.');
    }
    const { scope, pluginId, verifier, redirectUri, gatewayId } = pending;
    const spec = this.spec(pluginId);
    const client = await this.client(scope.workspaceId, pluginId);
    const answer = await this.token(spec.tokenUrl, client, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });
    if (!answer.refresh_token) {
      throw new PluginFailure('failed', 'The sign-in did not allow NetroBot to stay connected.');
    }
    const tokens: Tokens = {
      oauth: {
        refresh: answer.refresh_token,
        access: answer.access_token,
        expires: Date.now() + answer.expires_in * 1000,
      },
    };
    const signInId = randomUUID();
    await this.options.secrets.set(
      { workspaceId: scope.workspaceId, pluginId, name: signInName(signInId) },
      JSON.stringify(tokens),
    );

    await this.link(scope, pluginId, signInId, gatewayId);
    await this.tidy(scope);
  }

  /** For a server that takes a key the person pastes. Every gateway with its tools gets it. */
  async setKey(scope: Scope, pluginId: string, value: string): Promise<void> {
    this.person(scope);
    const spec = this.options.packages.find(
      ({ manifest, bundled }) => bundled && manifest.id === pluginId,
    )?.manifest.signIn;
    if (!spec || !('key' in spec)) {
      throw new PluginFailure('not_found', 'This server does not take a key.');
    }
    const signInId = await this.signIn(scope, pluginId, { [spec.key.name]: value.trim() });
    await this.link(scope, pluginId, signInId);
    await this.tidy(scope);
  }

  /** Puts an account into the gateways with these tools, or makes one if there is none. */
  private async link(scope: Scope, pluginId: string, signInId: Id, gatewayId?: Id) {
    const gateways = await this.options.plugins().use('gateways');
    const having = (await gateways.list(scope)).filter(
      ({ id, tools }) =>
        (gatewayId === undefined || id === gatewayId) &&
        tools.some((tool) => tool.pluginId === pluginId),
    );
    for (const gateway of having) {
      const tools = gateway.tools.map((tool) =>
        tool.pluginId === pluginId ? { pluginId, signInId } : tool,
      );
      await gateways.save(scope, { ...gateway, tools });
    }
    if (having.length > 0) return;
    const found = this.options.packages.find(({ manifest }) => manifest.id === pluginId)!;
    await gateways.save(scope, { name: found.manifest.name, tools: [{ pluginId, signInId }] });
  }

  /** Signs out of an account, in one gateway or in all. The tools stay, to connect again. */
  async disconnect(scope: Scope, pluginId: string, gatewayId?: Id): Promise<void> {
    this.person(scope);
    const gateways = await this.options.plugins().use('gateways');
    for (const gateway of await gateways.list(scope)) {
      if (gatewayId !== undefined && gateway.id !== gatewayId) continue;
      if (!gateway.tools.some((tool) => tool.pluginId === pluginId && tool.signInId)) continue;
      const tools = gateway.tools.map((tool) => (tool.pluginId === pluginId ? { pluginId } : tool));
      await gateways.save(scope, { ...gateway, tools });
    }
    await this.tidy(scope);
  }

  /** Forgets the accounts that no gateway uses any more. */
  async tidy(scope: Scope): Promise<void> {
    const workspaceId = this.person(scope);
    const { packages, plugins, secrets } = this.options;
    const listed = await (await plugins().use('gateways')).list(scope);
    const used = new Set(
      listed.flatMap(({ tools }) => tools.map(({ signInId }) => signInName(signInId ?? ''))),
    );
    for (const { manifest } of packages) {
      if (manifest.type !== 'tools') continue;
      const pluginId = manifest.id;
      const kept = (await secrets.names({ workspaceId, pluginId })).filter((name) =>
        name.startsWith(signInName('')),
      );
      const last = !kept.some((name) => used.has(name));
      const revokeUrl = manifestSignIn(packages, pluginId)?.revokeUrl;
      for (const name of kept) {
        if (used.has(name)) continue;
        // Revoking one sign-in ends every other one to the same account, so only the last is.
        if (last && revokeUrl) {
          const saved = await secrets.get({ workspaceId, pluginId, name });
          const token = saved && (JSON.parse(saved) as Partial<Tokens>).oauth?.refresh;
          const body = token && new URLSearchParams({ token });
          // Forgotten here even if the provider cannot be reached.
          if (body) await fetch(revokeUrl, { method: 'POST', body }).catch(() => undefined);
        }
        await secrets.delete({ workspaceId, pluginId, name });
      }
    }
  }

  private spec(pluginId: string) {
    const spec = manifestSignIn(this.options.packages, pluginId);
    if (!spec) throw new PluginFailure('not_found', 'There is nothing to sign in to.');
    return spec;
  }

  private async client(workspaceId: Id, pluginId: string): Promise<Client> {
    const saved = await this.options.secrets.get({ workspaceId, pluginId, name: clientName });
    if (saved === undefined) throw new PluginFailure('invalid', 'Add the key file first.');
    return JSON.parse(saved) as Client;
  }

  private async token(url: string, client: Client, fields: Record<string, string>) {
    const body = new URLSearchParams({
      ...fields,
      client_id: client.id,
      client_secret: client.secret,
    });
    const response = await fetch(url, { method: 'POST', body, redirect: 'error' });
    if (!response.ok) {
      // What comes back is not shown, because it can repeat what was sent.
      throw new PluginFailure(
        response.status < 500 ? 'not_allowed' : 'unavailable',
        response.status < 500
          ? 'The account is no longer signed in. Connect it again under Gateways.'
          : 'The sign-in service cannot be reached. Try again later.',
      );
    }
    return (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };
  }

  /** For starting a copy of a server with one account. */
  async keys(pluginId: string, signInId: Id): Promise<Record<string, string>> {
    const place = { workspaceId: 'home', pluginId, name: signInName(signInId) };
    const saved = await this.options.secrets.get(place);
    if (saved === undefined) {
      throw new PluginFailure('not_found', 'That account is no longer signed in.');
    }
    const kept = JSON.parse(saved) as Record<string, string> | Tokens;
    if (!('oauth' in kept) || typeof kept.oauth !== 'object') {
      return kept as Record<string, string>;
    }
    const { oauth } = kept as Tokens;
    // A minute early, so that it does not run out on the way.
    if (oauth.expires < Date.now() + 60_000) {
      const answer = await this.token(
        this.spec(pluginId).tokenUrl,
        await this.client('home', pluginId),
        { grant_type: 'refresh_token', refresh_token: oauth.refresh },
      );
      oauth.access = answer.access_token;
      oauth.refresh = answer.refresh_token ?? oauth.refresh;
      oauth.expires = Date.now() + answer.expires_in * 1000;
      await this.options.secrets.set(place, JSON.stringify(kept));
    }
    return { Authorization: `Bearer ${oauth.access}` };
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'A person must change what is connected.');
    }
    return workspaceId;
  }
}

/** An MCP server that the owner added by its command or address, and not as a plugin. */
const byOwner = ({ manifest, bundled }: PluginPackage) =>
  !bundled && manifest.type === 'tools' && manifest.author.name === addedBy;

function manifestSignIn(packages: PluginPackage[], pluginId: string) {
  const found = packages.find(({ manifest }) => manifest.id === pluginId);
  const spec = found?.bundled ? found.manifest.signIn : undefined;
  return spec && 'oauth' in spec ? spec.oauth : undefined;
}
