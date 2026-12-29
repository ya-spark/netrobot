import type { Accounts } from './accounts.js';
import type { Agents } from './agents.js';
import type { Automation } from './automation.js';
import type { Id, Scope } from './basics.js';
import type { Channel } from './channels.js';
import type { Core, Store } from './core.js';
import type { Gateways, Tools } from './gateways.js';
import type { PluginType } from './manifest.js';
import type { Memory } from './memory.js';
import type { Models } from './models.js';
import type { Framework } from './framework.js';
import type { Safety } from './safety.js';

export type PluginState = 'installed' | 'starting' | 'active' | 'stopping' | 'off' | 'failed';

/** What each type of plugin provides. */
export interface Interfaces {
  accounts: Accounts;
  agents: Agents;
  framework: Framework;
  models: Models;
  memory: Memory;
  gateways: Gateways;
  tools: Tools;
  channels: Channel;
  automation: Automation;
  safety: Safety;
}

/** The entry file exports one of these as its default. */
export interface Plugin<T extends PluginType = PluginType> {
  start(core: Core): Promise<Interfaces[T]>;
  /** Finish or hand back open work. The core stops waiting after a set time. */
  stop(): Promise<void>;
  /** One entry for each data version after the first. */
  migrations?: Migration[];
}

export interface Migration {
  to: number;
  up(store: Store, scope: Scope): Promise<void>;
  down(store: Store, scope: Scope): Promise<void>;
}

/** Every type of plugin has these, as well as its own calls. */
export interface Base {
  health(): Promise<{ ok: boolean; message?: string }>;
  /** Optional features this plugin supports. */
  features(): Promise<string[]>;
}

export interface LeftBehind {
  id: Id;
  reason: string;
}

/** Types that hold data a replacement must take over. */
export interface Movable<Item> {
  /** In the type's standard format, not the plugin's own. */
  export(scope: Scope): AsyncIterable<Item>;
  /** Says what it could not take, before the old plugin is switched off. */
  import(scope: Scope, items: AsyncIterable<Item>): Promise<{ moved: number; left: LeftBehind[] }>;
}
