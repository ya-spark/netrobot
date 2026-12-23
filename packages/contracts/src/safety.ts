import type { Id, Json, Scope, Time } from './basics.js';
import type { Draft } from './core.js';
import type { Base, Movable } from './plugin.js';

/** "delete" can be undone, such as moving to a bin. "erase" deletes for good. */
export type Effect =
  'read' | 'draft' | 'change' | 'send' | 'post' | 'spend' | 'delete' | 'erase' | 'run';

/** A person is asked every time. No rule can allow these in advance, and the core checks it too. */
export const alwaysAsk: readonly Effect[] = ['spend', 'erase'];

export interface Action {
  /** Such as "gmail.send". */
  name: string;
  effect: Effect;
  /** One line for the person who approves it. */
  summary: string;
  /** Exactly what will happen. Approval covers this content and nothing else. */
  details: Json;
  /** What a rule can be narrowed to, such as { recipient: ["sam@example.com"] }. */
  targets: { [name: string]: string[] };
}

export type Answer = 'allow' | 'ask' | 'deny';

/** One rule on the Permissions screen. Allowing more always takes a click by a person. */
export interface Permission {
  id: Id;
  /** One agent, or every agent in the workspace. */
  agentId: Id | 'every';
  /** Such as "gmail.send", or every action with an effect, such as { effect: "read" }. */
  action: string | { effect: Effect };
  /**
   * Empty means any target. Otherwise "allow" applies only if every target of the action is
   * listed, and "ask" and "deny" apply if any one of them is.
   */
  only: { [target: string]: string[] };
  answer: Answer;
  /** Who made it, and the request it came from, if any. */
  madeBy: Id;
  madeAt: Time;
  approvalId?: Id;
  /** After this, the rule no longer applies. */
  until?: Time;
}

/** Each decision names the rule it came from. With none, the default for the effect was used. */
export type Decision =
  | { answer: 'allow'; ruleId?: Id }
  | { answer: 'ask'; ruleId?: Id; approvalId: Id }
  | { answer: 'deny'; ruleId?: Id; reason: string };

export interface Approval {
  id: Id;
  agentId: Id;
  jobId: Id;
  action: Action;
  askedAt: Time;
  /** Rules the person can choose to save, narrowest first. Empty for `alwaysAsk` effects. */
  suggested: Pick<Permission, 'agentId' | 'action' | 'only'>[];
}

/** Decides. The core enforces the decision, and denies if there is none. */
export interface Safety extends Base, Movable<Permission> {
  /** Asked again for every action, so a changed rule applies at once. */
  decide(scope: Scope, action: Action): Promise<Decision>;
  /** What `decide` would answer, without asking anyone. */
  preview(scope: Scope, action: Pick<Action, 'name' | 'effect' | 'targets'>): Promise<Answer>;
  waiting(scope: Scope): Promise<Approval[]>;
  rules(scope: Scope, agentId?: Id): Promise<Permission[]>;

  // Only the core makes the calls below: for a signed-in person or their linked chat account,
  // or for a change it has accepted through `Core.manage`.

  /**
   * With `keep`, the answer is saved as a rule: "Allow always" or "Deny always". That, and
   * `edited`, are accepted only from the web app. The core runs the edited action in place of
   * the one the agent asked for.
   */
  answer(
    scope: Scope,
    approvalId: Id,
    answer: 'allow' | 'deny',
    keep?: Pick<Permission, 'agentId' | 'action' | 'only' | 'until'>,
    edited?: Json,
  ): Promise<void>;
  saveRule(scope: Scope, rule: Draft<Omit<Permission, 'madeBy' | 'madeAt'>>): Promise<Permission>;
  deleteRule(scope: Scope, id: Id): Promise<void>;
}
