import type { Id, Json, Page, Scope, Time } from './basics.js';
import type { Draft } from './core.js';
import type { Base, Movable } from './plugin.js';

export interface Rule {
  id: Id;
  name: string;
  on: { type: 'time'; cron: string; timeZone: string } | { type: string; settings: Json };
  start: { type: 'agent'; agentId: Id; text: string } | { type: 'workflow'; workflowId: Id };
  paused: boolean;
}

export interface Automation extends Base, Movable<Rule> {
  list(scope: Scope): Promise<Rule[]>;
  save(scope: Scope, rule: Draft<Rule>): Promise<Rule>;
  delete(scope: Scope, id: Id): Promise<void>;
  /** Newest first. `missed` says why a run did not happen. */
  history(
    scope: Scope,
    ruleId: Id,
    after?: string,
  ): Promise<Page<{ at: Time; jobId?: Id; missed?: string }>>;
}
