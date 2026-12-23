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
  signInForm(): Promise<Json>;
  /** The core turns a successful sign-in into a session. Gives seconds to wait, if any. */
  signIn(details: Json): Promise<{ user: User } | { refused: string; retryAfter?: number }>;
  user(id: Id): Promise<User | undefined>;
  workspaces(userId: Id): Promise<Workspace[]>;
  can(
    scope: Scope,
    what: 'use' | 'edit' | 'manage',
    target: { type: string; id: Id },
  ): Promise<boolean>;
}
