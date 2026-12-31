import {
  type PasswordPlace,
  PasswordRefused,
  Passwords,
  type SavedPassword,
  standard,
} from '@netro-auth/core';
import {
  type Accounts,
  type Core,
  definePlugin,
  healthy,
  type Json,
  PluginFailure,
  type Scope,
  type User,
  type Workspace,
} from '@netro-runtime/plugin-sdk';

const owner: User = { id: 'owner', name: 'Owner', role: 'owner' };
const workspace: Workspace = { id: 'home', name: 'Home', ownerId: owner.id };

async function accounts(core: Core, now: () => number): Promise<Accounts> {
  const passwords = new Passwords(now);
  // Read each time, because the command line can change it while NetroBot runs.
  const at = (scope: Scope): PasswordPlace => ({
    get: async () =>
      (await core.store.get(scope, 'passwords', owner.id)) as unknown as SavedPassword | undefined,
    set: async (value) => {
      await core.store.put(scope, 'passwords', owner.id, value as unknown as Json);
    },
  });

  return {
    ...healthy,
    signInForm: async (scope) => ({
      type: 'object',
      properties: {
        username: { type: 'string', title: 'Username' },
        password: { type: 'string', title: 'Password', format: 'password' },
      },
      required: ['username', 'password'],
      // Only while that is so. The server shows it to nobody outside this computer.
      ...((await at(scope).get()) === undefined && {
        description: `First time here? The username is "${standard.username}" and the password is "${standard.password}". You then choose your own.`,
      }),
    }),
    async signIn(scope, details) {
      const given = (details ?? {}) as { username?: Json; password?: Json };
      const result = await passwords.check(at(scope), given);
      if (result.ok) return { user: owner, ...(result.mustChange && { mustChange: true }) };
      const { refused, retryAfter } = result;
      return { refused, ...(retryAfter !== undefined && { retryAfter }) };
    },
    async setPassword(scope, userId, password) {
      if (userId !== owner.id) throw new PluginFailure('not_found', 'There is no such user.');
      await passwords.set(at(scope), password).catch((error: unknown) => {
        if (error instanceof PasswordRefused) throw new PluginFailure('invalid', error.message);
        throw error;
      });
    },
    user: async (id) => (id === owner.id ? owner : undefined),
    workspaces: async (userId) => (userId === owner.id ? [workspace] : []),
    can: async (scope) => scope.userId === owner.id && scope.workspaceId === workspace.id,
    async *export(scope) {
      const found = await at(scope).get();
      if (found) yield { kind: 'user' as const, value: { ...found } };
    },
    async import(scope, items) {
      let moved = 0;
      for await (const { value } of items) {
        await at(scope).set(value as unknown as SavedPassword);
        moved++;
      }
      return { moved, left: [] };
    },
  };
}

export function localAccounts(now: () => number = Date.now) {
  return definePlugin('accounts', {
    start: (core) => accounts(core, now),
    async stop() {},
  });
}

export default localAccounts();
