import type { PluginType } from './manifest.js';
import type { Base, Interfaces } from './plugin.js';

/** A "call" gives one answer. A "stream" gives many, one after the other. */
export type CallKind = 'call' | 'stream';

const base: Record<keyof Base, CallKind> = { health: 'call', features: 'call' };
const movable = { export: 'stream', import: 'call' } as const;

/** Every call a plugin of each type must have. The compiler keeps it complete. */
export const calls: {
  readonly [T in PluginType]: Readonly<Record<keyof Interfaces[T], CallKind>>;
} = {
  accounts: {
    ...base,
    ...movable,
    signInForm: 'call',
    signIn: 'call',
    setPassword: 'call',
    user: 'call',
    workspaces: 'call',
    can: 'call',
  },
  agents: {
    ...base,
    ...movable,
    list: 'call',
    get: 'call',
    create: 'call',
    update: 'call',
    delete: 'call',
    templates: 'call',
    skills: 'call',
    saveSkill: 'call',
    deleteSkill: 'call',
  },
  framework: {
    ...base,
    start: 'call',
    watch: 'stream',
    continue: 'call',
    redirect: 'call',
    pause: 'call',
    resume: 'call',
    stop: 'call',
    status: 'call',
    unfinished: 'call',
  },
  models: { ...base, list: 'call', run: 'stream' },
  memory: {
    ...base,
    ...movable,
    save: 'call',
    recall: 'call',
    list: 'call',
    update: 'call',
    delete: 'call',
  },
  gateways: {
    ...base,
    ...movable,
    list: 'call',
    save: 'call',
    delete: 'call',
    toolsFor: 'call',
    call: 'call',
  },
  tools: { ...base, list: 'call', call: 'call' },
  channels: { ...base, incoming: 'stream', file: 'call', send: 'call' },
  automation: {
    ...base,
    ...movable,
    list: 'call',
    save: 'call',
    delete: 'call',
    history: 'call',
  },
  safety: {
    ...base,
    ...movable,
    decide: 'call',
    preview: 'call',
    waiting: 'call',
    rules: 'call',
    answer: 'call',
    saveRule: 'call',
    deleteRule: 'call',
  },
};

/** The calls that something claiming to be a plugin of this type does not have. */
export function missingCalls(type: PluginType, provided: unknown): string[] {
  const has = (provided ?? {}) as Record<string, unknown>;
  return Object.keys(calls[type]).filter((name) => typeof has[name] !== 'function');
}
