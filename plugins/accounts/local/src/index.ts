import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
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

const hash = promisify(scrypt) as (password: string, salt: Buffer, size: number) => Promise<Buffer>;

/** Known to everyone, so it opens nothing until it has been changed. */
const first = 'netrobot';
const shortest = 8;
/** Wrong passwords before each further one has to wait. */
const free = 5;

interface Saved {
  salt: string;
  hash: string;
}

const owner: User = { id: 'owner', name: 'Owner', role: 'owner' };
const workspace: Workspace = { id: 'home', name: 'Home', ownerId: owner.id };

async function accounts(core: Core, now: () => number): Promise<Accounts> {
  let wrong = 0;
  let waitUntil = 0;

  // Read each time, because the command line can change it while NetroBot runs.
  const saved = async (scope: Scope) =>
    (await core.store.get(scope, 'passwords', owner.id)) as unknown as Saved | undefined;
  const save = async (scope: Scope, value: Saved) => {
    await core.store.put(scope, 'passwords', owner.id, value as unknown as Json);
  };
  async function matches(found: Saved | undefined, given: string) {
    if (!found) return given === first;
    const tried = await hash(given, Buffer.from(found.salt, 'hex'), 32);
    return timingSafeEqual(tried, Buffer.from(found.hash, 'hex'));
  }

  return {
    ...healthy,
    signInForm: async (scope) => ({
      type: 'object',
      properties: { password: { type: 'string', title: 'Password', format: 'password' } },
      required: ['password'],
      ...((await saved(scope)) === undefined && {
        description: `First time here? The password is "${first}". You then choose your own.`,
      }),
    }),
    async signIn(scope, details) {
      const left = Math.ceil((waitUntil - now()) / 1000);
      if (left > 0) {
        return { refused: `Too many wrong passwords. Wait ${left} seconds.`, retryAfter: left };
      }
      const given = (details as { password?: Json } | null)?.password;
      // Counted before the password is checked, so that many at once cannot slip through.
      wrong++;
      const wait = wrong > free ? Math.min(2 ** (wrong - free - 1), 300) : 0;
      waitUntil = now() + wait * 1000;
      const found = await saved(scope);
      if (typeof given === 'string' && (await matches(found, given))) {
        wrong = 0;
        waitUntil = 0;
        return { user: owner, ...(!found && { mustChange: true }) };
      }
      return { refused: 'That password is not right.', ...(wait > 0 && { retryAfter: wait }) };
    },
    async setPassword(scope, userId, password) {
      if (userId !== owner.id) throw new PluginFailure('not_found', 'There is no such user.');
      if (password.length < shortest || password.toLowerCase() === first) {
        throw new PluginFailure(
          'invalid',
          `Choose a password of at least ${shortest} characters that is not "${first}".`,
        );
      }
      const salt = randomBytes(16);
      const secret = await hash(password, salt, 32);
      await save(scope, { salt: salt.toString('hex'), hash: secret.toString('hex') });
      wrong = 0;
      waitUntil = 0;
    },
    user: async (id) => (id === owner.id ? owner : undefined),
    workspaces: async (userId) => (userId === owner.id ? [workspace] : []),
    can: async (scope) => scope.userId === owner.id && scope.workspaceId === workspace.id,
    async *export(scope) {
      const found = await saved(scope);
      if (found) yield { kind: 'user' as const, value: { ...found } };
    },
    async import(scope, items) {
      let moved = 0;
      for await (const { value } of items) {
        await save(scope, value as unknown as Saved);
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
