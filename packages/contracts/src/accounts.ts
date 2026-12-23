import type { Id, Json, Scope } from './basics.js';
import type { Base, Movable } from './plugin.js';

export interface User {
  id: Id;
  name: string;
  role: 'owner' | 'admin' | 'member';
}

export interface Workspace {
  id: Id;
  name: string;
  ownerId: Id;
}

export interface Accounts extends Base, Movable<{ kind: 'user' | 'workspace'; value: Json }> {
  /** What the sign-in page asks for, as a JSON Schema. */
  signInForm(scope: Scope): Promise<Json>;
  /**
   * The core turns a successful sign-in into a session. Gives seconds to wait, if any. With
   * `mustChange`, nothing but a new password is allowed.
   */
  signIn(
    scope: Scope,
    details: Json,
  ): Promise<{ user: User; mustChange?: boolean } | { refused: string; retryAfter?: number }>;
  /** Refuses a password that is too weak. The core has checked who is asking. */
  setPassword(scope: Scope, userId: Id, password: string): Promise<void>;
  user(id: Id): Promise<User | undefined>;
  workspaces(userId: Id): Promise<Workspace[]>;
  can(
    scope: Scope,
    what: 'use' | 'edit' | 'manage',
    target: { type: string; id: Id },
  ): Promise<boolean>;
}
