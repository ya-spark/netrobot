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
import { Slot } from './slot.js';
import { defaultLimits, limited, type Limits, Supervisor } from './supervisor.js';

/** The parts of the core that the loader does not provide itself. */
export type Services = Omit<Core, 'pluginId' | 'use'>;

/** A plugin to start, and where its data is. */
export type Placed = PluginPackage & {
  /** What it does the job of. Its type, or its own id when there can be many. */
  slot?: string;
  dataSet?: string;
};

export interface PluginsOptions {
  services: (manifest: Manifest, dataSet: string) => Services;
  /** Puts the permission gate around what one plugin gets from another. */
  guard: <T extends PluginType>(
    user: Manifest,
    used: Manifest,
    calls: Interfaces[T],
    signInId?: Id,
  ) => Interfaces[T];
  /** Brings a plugin's saved data up to date, before it starts. */
  prepare?: (manifest: Manifest, plugin: Plugin, core: Core, dataSet: string) => Promise<void>;
  limits?: Partial<Limits>;
  /** One saved sign-in, as environment variables for the tool that uses it. */
  signIn?: (pluginId: string, signInId: Id) => Promise<Record<string, string>>;
  onState?: (plugin: StateChange, state: PluginState, problem?: string) => void;
}

interface StateChange {
  id: string;
  type: PluginType;
  slot: string;
  dataSet: string;
}

export interface Loaded {
  package: PluginPackage;
  slot: string;
  dataSet: string;
  /** Until it is, nothing it does reaches anything outside it. */
  live: boolean;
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
  private readonly slots = new Map<string, Slot>();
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
  async start(packages: Placed[]): Promise<PluginStatus[]> {
    const accepted: Placed[] = [];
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
    for (const item of order as Placed[]) {
      const { type, permissions } = item.manifest;
      const loaded = this.load(item);
      this.makeLive(loaded);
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

  private load(item: Placed): Loaded {
    const { type, id } = item.manifest;
    const loaded: Loaded = {
      package: item,
      slot: item.slot ?? (singleTypes.includes(type) ? type : id),
      dataSet: item.dataSet ?? id,
      live: false,
      core: undefined as never,
      copies: new Map(),
    };
    loaded.core = this.coreFor(loaded);
    return loaded;
  }

  /** Turns on, while running, a plugin of a type that can have many. */
  async add(item: Placed): Promise<void> {
    const { id, type, name } = item.manifest;
    if (singleTypes.includes(type) || this.loaded.has(id)) {
      throw new PluginFailure('invalid', `${name} cannot be added.`);
    }
    const loaded = this.load(item);
    this.makeLive(loaded);
    // A tool starts when it is first used.
    if (type !== 'tools') await this.copy(loaded).start();
  }

  /** Turns one of those off. */
  async remove(id: string): Promise<void> {
    const loaded = this.loaded.get(id);
    if (!loaded || singleTypes.includes(loaded.package.manifest.type)) return;
    loaded.live = false;
    this.loaded.delete(id);
    this.slot(loaded.slot).current = undefined;
    await this.close(loaded);
  }

  private slot(name: string): Slot {
    const slot = this.slots.get(name) ?? new Slot();
    this.slots.set(name, slot);
    return slot;
  }

  private makeLive(loaded: Loaded) {
    loaded.live = true;
    this.loaded.set(loaded.package.manifest.id, loaded);
    this.slot(loaded.slot).current =
      loaded.package.manifest.type === 'tools' ? undefined : this.copy(loaded);
  }

  /** Every plugin in use, whether it works or not. */
  live(): Loaded[] {
    return [...this.loaded.values()];
  }

  /** The plugin that does this job now, if any. */
  current(slot: string): Loaded | undefined {
    return [...this.loaded.values()].find((loaded) => loaded.slot === slot);
  }

  /** Starts a plugin beside the others, where nobody can use it yet. Throws if it does not work. */
  async open(item: Placed): Promise<Loaded> {
    const others = [...this.loaded.values()]
      .filter(({ slot }) => slot !== item.slot)
      .map((loaded) => loaded.package);
    const { circles } = startOrder([...others, item]);
    if (circles.has(item)) throw new PluginFailure('invalid', circles.get(item)!);
    const loaded = this.load(item);
    const copy = this.copy(loaded);
    await copy.start();
    if (copy.state !== 'active') {
      const problem = copy.problem ?? `${item.manifest.name} did not start.`;
      await copy.stop();
      throw new PluginFailure('failed', problem);
    }
    return loaded;
  }

  async close({ copies }: Loaded): Promise<void> {
    await Promise.all([...copies.values()].map((copy) => copy.stop()));
  }

  /** The plugin's own calls, which are not held back. */
  direct<T extends PluginType>(loaded: Loaded): Interfaces[T] {
    return this.copy(loaded).calls as unknown as Interfaces[T];
  }

  /**
   * Makes new calls wait, and waits for those under way. Gives back what lets them go on. If it
   * takes too long, everything goes on as before.
   */
  async hold(slotName: string, limit: number): Promise<() => void> {
    const slot = this.slot(slotName);
    const release = slot.close();
    try {
      await limited(limit, 'The work that is under way', slot.idle());
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  /** From now on, every call goes to this one. Gives back the one before. */
  swap(next: Loaded): Loaded | undefined {
    const before = this.current(next.slot);
    if (before) {
      before.live = false;
      this.loaded.delete(before.package.manifest.id);
    }
    this.makeLive(next);
    return before;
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
      ({ package: { manifest }, slot }) =>
        manifest.type === type &&
        (pluginId === undefined || manifest.id === pluginId || slot === pluginId),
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
    const { type } = loaded.package.manifest;
    if (type !== 'tools') return this.slot(loaded.slot).calls(type) as unknown as Interfaces[T];
    const { name, signIn } = loaded.package.manifest;
    if (signInId === undefined && loaded.package.bundled && signIn && 'oauth' in signIn) {
      throw new PluginFailure('unavailable', `${name} is not connected.`, { retry: false });
    }
    const copy = this.copy(loaded, signInId);
    if (!this.stopping && copy.state === 'installed') await copy.start();
    return copy.calls as unknown as Interfaces[T];
  }

  private refuse(item: Placed, problem: string) {
    const { id, type } = item.manifest;
    this.refused.push({ id, type, state: 'failed', problem });
    const { slot = id, dataSet = id } = item;
    this.options.onState?.({ id, type, slot, dataSet }, 'failed', problem);
  }

  private coreFor(loaded: Loaded): Core {
    const { manifest } = loaded.package;
    const allowed = manifest.permissions;
    const services = this.options.services(manifest, loaded.dataSet);
    const refused = (what: string) =>
      new PluginFailure('not_allowed', `${manifest.name} does not have permission to ${what}.`);
    return plainCore({
      ...services,
      pluginId: manifest.id,
      act: async (scope, callId, action, run) => {
        if (!loaded.live) throw new PluginFailure('not_allowed', `${manifest.name} is not in use.`);
        return services.act(scope, callId, action, run);
      },
      use: async (type, pluginId, signInId) => {
        if (!allowed.use?.includes(type)) throw refused(`use a plugin of type "${type}"`);
        const found = this.find(type, pluginId);
        const calls = await this.reach<typeof type>(found, signInId);
        return this.options.guard<typeof type>(manifest, found.package.manifest, calls, signInId);
      },
      events: {
        emit: async (scope, name, data) => {
          if (loaded.live) await services.events.emit(scope, name, data);
        },
        on: async (name, handler) => {
          if (!allowed.events?.includes(name)) throw refused(`receive "${name}"`);
          await services.events.on(name, async (scope, data) => {
            if (loaded.live) await handler(scope, data);
          });
        },
      },
      manage: allowed.manage
        ? services.manage
        : {
            plugins: () => Promise.reject(refused('look at other plugins')),
            activity: () => Promise.reject(refused('look at the activity history')),
            change: () => Promise.reject(refused('change anything here')),
            pass: () => Promise.reject(refused('change anything here')),
          },
    });
  }

  private copy(loaded: Loaded, signInId?: Id): Supervisor {
    const key = signInId ?? '';
    const before = loaded.copies.get(key);
    if (before) return before;
    const { package: item, core, slot, dataSet } = loaded;
    const { manifest, bundled } = item;
    const copy = new Supervisor({
      type: manifest.type,
      name: manifest.name,
      core,
      limits: this.limits,
      canEnd: !bundled || manifest.type === 'tools',
      make: (onCrash) => this.make(item, signInId, onCrash),
      prepare: async (plugin) => this.options.prepare?.(manifest, plugin, core, dataSet),
      onState: (state, problem) => {
        const { id, type } = manifest;
        this.options.onState?.({ id, type, slot, dataSet }, state, problem);
      },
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
      const environment = async (): Promise<Record<string, string>> =>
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
