/**
 * The interfaces every NetroBot plugin builds on. These rules hold for all of them:
 *
 * - Every call is asynchronous, and passes only plain data that can be sent between
 *   processes. A plugin cannot tell which process it runs in.
 * - Every call carries a `Scope` made by the core. A plugin can pass it on, but cannot
 *   create one or widen it.
 * - Optional features are named in `features()`, so callers check first.
 *
 * They are drafts until the first public release, and can change freely until then.
 */
export * from './accounts.js';
export * from './agents.js';
export * from './automation.js';
export * from './basics.js';
export * from './calls.js';
export * from './channels.js';
export * from './core.js';
export * from './crossing.js';
export * from './errors.js';
export * from './gateways.js';
export * from './manifest.js';
export * from './memory.js';
export * from './models.js';
export * from './plugin.js';
export * from './runtime.js';
export * from './safety.js';

export * from './api.js';

/** What the server reports about itself. */
export interface ServerStatus {
  name: 'NetroBot';
  version: string;
}
