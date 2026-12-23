import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Accounts, Core, Json, User, Workspace } from '../index.js';
import { healthy } from '../index.js';

const hash = promisify(scrypt) as (password: string, salt: Buffer, size: number) => Promise<Buffer>;

type Item = { kind: 'user' | 'workspace'; value: Json };

/** One owner with one password, kept only while it runs. */
export async function exampleAccounts(_core: Core, password: string): Promise<Accounts> {
  const salt = randomBytes(16);
  let secret = { salt, hash: await hash(password, salt, 32) };
  const owner: User = { id: 'owner', name: 'Owner', role: 'owner' };
  const workspace: Workspace = { id: 'workspace-1', name: 'Home', ownerId: owner.id };
  let wrong = 0;
  let mustChange = true;

  return {
    ...healthy,
    signInForm: async () => ({
      type: 'object',
      properties: { password: { type: 'string', format: 'password' } },
      required: ['password'],
    }),
    async signIn(_scope, details) {
      const given = (details as { password?: Json } | null)?.password;
      const tried = await hash(typeof given === 'string' ? given : '', secret.salt, 32);
      if (timingSafeEqual(tried, secret.hash)) {
        wrong = 0;
        return { user: owner, ...(mustChange && { mustChange }) };
      }
      wrong++;
      return { refused: 'That password is not right.', ...(wrong > 4 && { retryAfter: 30 }) };
    },
    async setPassword(_scope, _userId, password) {
      secret = { salt, hash: await hash(password, salt, 32) };
      mustChange = false;
    },
    user: async (id) => (id === owner.id ? owner : undefined),
    workspaces: async (userId) => (userId === owner.id ? [workspace] : []),
    can: async (scope) => scope.userId === owner.id && scope.workspaceId === workspace.id,
    async *export() {
      yield {
        kind: 'user',
        value: { salt: secret.salt.toString('hex'), hash: secret.hash.toString('hex') },
      } satisfies Item;
    },
    async import(_scope, items) {
      let moved = 0;
      for await (const { value } of items) {
        const saved = value as { salt: string; hash: string };
        secret = { salt: Buffer.from(saved.salt, 'hex'), hash: Buffer.from(saved.hash, 'hex') };
        moved++;
      }
      return { moved, left: [] };
    },
  };
}
