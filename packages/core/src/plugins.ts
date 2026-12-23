import {
  type Core,
  type Id,
  type Interfaces,
  type Manifest,
  type Plugin,
  PluginFailure,
  type PluginState,
  type PluginType,
  singleTypes,
} from '@netrobot/contracts';
import { isolated } from './isolated.js';
import { mcpTools } from './mcp-tools.js';
import { entryUrl, type PluginPackage, startOrder } from './packages.js';
import { plainCore } from './remote-core.js';
import { defaultLimits, type Limits, Supervisor } from './supervisor.js';

/** The parts of the core that the loader does not provide itself. */
export type Services = Omit<Core, 'pluginId' | 'use'>;

export interface PluginsOptions {
  services: (manifest: Manifest) => Services;
  /** Puts the permission gate around what one plugin gets from another. */
  guard: <T extends PluginType>(
    user: Manifest,
    used: Manifest,
    calls: Interfaces[T],
    signInId?: Id,
  ) => Interfaces[T];
  /** Brings a plugin's saved data up to date, before it starts. */
  prepare?: (manifest: Manifest, plugin: Plugin, core: Core) => Promise<void>;
  limits?: Partial<Limits>;
  /** One saved sign-in, as environment variables for the tool that uses it. */
  signIn?: (pluginId: string, signInId: Id) => Promise<Record<string, string>>;
  onState?: (pluginId: string, state: PluginState, problem?: string) => void;
}

interface Loaded {
  package: PluginPackage;
  core: Core;
  /** The running copies. A tool has one for each sign-in, and any other plugin has just one. */
  copies: Map<string, Supervisor>;
}

export interface PluginStatus {
  id: string;
  type: PluginType;
  state: PluginState;
  problem?: string;
}

/** Starts, connects and stops every plugin. */
export class Plugins {
  private readonly loaded = new Map<string, Loaded>();
  private readonly refused: PluginStatus[] = [];
  private readonly limits: Limits;
  private stopping = false;

  constructor(private readonly options: PluginsOptions) {
    this.limits = { ...defaultLimits, ...options.limits };
  }

  /**
   * Starts each one as soon as those it needs are done, whether they started or failed. So one
   * that fails or hangs does not hold up the rest. It ends when none is still starting.
   */
  async start(packages: PluginPackage[]): Promise<PluginStatus[]> {
    const accepted: PluginPackage[] = [];
    for (const item of packages) {
      const { id, type, name } = item.manifest;
      const same = accepted.find(({ manifest }) => manifest.id === id);
      const rival = singleTypes.includes(type)
        ? accepted.find(({ manifest }) => manifest.type === type)
        : undefined;
      if (same) this.refuse(item, `There is already a plugin with the id "${id}".`);
      else if (rival) {
        this.refuse(item, `${name} cannot run beside ${rival.manifest.name}. Only one can be on.`);
      } else accepted.push(item);
    }

    const { order, circles } = startOrder(accepted);
    for (const [item, reason] of circles) this.refuse(item, reason);
    const started = new Map<PluginPackage, Promise<void>>();
    for (const item of order) {
      const { type, permissions } = item.manifest;
      const loaded: Loaded = { package: item, core: this.coreFor(item), copies: new Map() };
      this.loaded.set(item.manifest.id, loaded);
      // A tool starts when it is first used, because only then is its sign-in known.
      if (type === 'tools') continue;
      const needed = [...started]
        .filter(([other]) => permissions.use?.includes(other.manifest.type))
        .map(([, start]) => start);
      const copy = this.copy(loaded);
      started.set(
        item,
        Promise.all(needed).then(() => (this.stopping ? undefined : copy.start())),
      );
    }
    await Promise.all(started.values());
    return this.status();
  }

  /** Stops them in the opposite order, so nothing loses what it needs too early. */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const { copies } of [...this.loaded.values()].reverse()) {
      await Promise.all([...copies.values()].map((copy) => copy.stop()));
    }
  }

  status(): PluginStatus[] {
    const running = [...this.loaded.values()].map(({ package: { manifest }, copies }) => {
      const all = [...copies.values()];
      const worst = all.find(({ state }) => state !== 'active') ?? all[0];
      return {
        id: manifest.id,
        type: manifest.type,
        state: worst?.state ?? 'installed',
        ...(worst?.problem !== undefined && { problem: worst.problem }),
      };
    });
    return [...running, ...this.refused];
  }

  /** For the core itself. A plugin goes through its own `Core.use`, which checks permission. */
  async use<T extends PluginType>(
    type: T,
    pluginId?: string,
    signInId?: Id,
  ): Promise<Interfaces[T]> {
    return this.reach<T>(this.find(type, pluginId), signInId);
  }

  private find(type: PluginType, pluginId?: string): Loaded {
    const found = [...this.loaded.values()].filter(
      ({ package: { manifest } }) =>
        manifest.type === type && (pluginId === undefined || manifest.id === pluginId),
    );
    if (found.length === 0) {
      const which = pluginId === undefined ? `of type "${type}"` : `called "${pluginId}"`;
      throw new PluginFailure('unavailable', `There is no plugin ${which}.`);
    }
    if (found.length > 1) {
      throw new PluginFailure('invalid', `There are several plugins of type "${type}". Name one.`);
    }
    return found[0]!;
  }

  private async reach<T extends PluginType>(loaded: Loaded, signInId?: Id): Promise<Interfaces[T]> {
    const copy = this.copy(loaded, signInId);
    if (loaded.package.manifest.type === 'tools' && !this.stopping && copy.state === 'installed')
      await copy.start();
    return copy.calls as unknown as Interfaces[T];
  }

  private refuse({ manifest: { id, type } }: PluginPackage, problem: string) {
    this.refused.push({ id, type, state: 'failed', problem });
    this.options.onState?.(id, 'failed', problem);
  }

  private coreFor({ manifest }: PluginPackage): Core {
    const allowed = manifest.permissions;
    const services = this.options.services(manifest);
    const refused = (what: string) =>
      new PluginFailure('not_allowed', `${manifest.name} does not have permission to ${what}.`);
    return plainCore({
      ...services,
      pluginId: manifest.id,
      use: async (type, pluginId, signInId) => {
        if (!allowed.use?.includes(type)) throw refused(`use a plugin of type "${type}"`);
        const found = this.find(type, pluginId);
        const calls = await this.reach<typeof type>(found, signInId);
        return this.options.guard<typeof type>(manifest, found.package.manifest, calls, signInId);
      },
      events: {
        emit: services.events.emit,
        on: async (name, handler) => {
          if (!allowed.events?.includes(name)) throw refused(`receive "${name}"`);
          await services.events.on(name, handler);
        },
      },
      manage: allowed.manage
        ? services.manage
        : {
            plugins: () => Promise.reject(refused('look at other plugins')),
            activity: () => Promise.reject(refused('look at the activity history')),
            change: () => Promise.reject(refused('change NetroBot')),
          },
    });
  }

  private copy(loaded: Loaded, signInId?: Id): Supervisor {
    const key = signInId ?? '';
    const before = loaded.copies.get(key);
    if (before) return before;
    const { package: item, core } = loaded;
    const { manifest, bundled } = item;
    const copy = new Supervisor({
      type: manifest.type,
      name: manifest.name,
      core,
      limits: this.limits,
      canEnd: !bundled || manifest.type === 'tools',
      make: (onCrash) => this.make(item, signInId, onCrash),
      prepare: async (plugin) => this.options.prepare?.(manifest, plugin, core),
      onState: (state, problem) => this.options.onState?.(manifest.id, state, problem),
    });
    loaded.copies.set(key, copy);
    return copy;
  }

  private async make(
    item: PluginPackage,
    signInId: Id | undefined,
    onCrash: () => void,
  ): Promise<Plugin> {
    const { entry, type, id } = item.manifest;
    if (typeof entry !== 'string') {
      const environment =
        signInId === undefined ? {} : ((await this.options.signIn?.(id, signInId)) ?? {});
      return mcpTools(entry.mcp, { folder: item.folder, environment, onCrash });
    }
    const url = entryUrl(item);
    if (!item.bundled) return isolated(type, url, { onCrash, stopWithin: this.limits.stop / 2 });
    const { default: plugin } = (await import(url.href)) as { default?: Plugin };
    if (typeof plugin?.start !== 'function') {
      throw new PluginFailure('invalid', 'Its entry file has no plugin as its default export.');
    }
    return plugin;
  }
}
