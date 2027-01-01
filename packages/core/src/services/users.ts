import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type PasswordPlace, PasswordRefused, Passwords, type Sessions } from '@netro-auth/core';
import { type Id, PluginFailure, type Scope } from '@netro-runtime/contracts';
import { type ActivityLog, getOption, type Scopes, setOption } from '@netro-runtime/core';
import type { UserView } from '@netrobot/api';
import type { Selectable } from 'kysely';
import type { NetroBotDatabase } from '../product-data/database.js';
import type { NetroBotTables } from '../product-data/tables.js';
import type { Live } from './live.js';

export type UserRow = Selectable<NetroBotTables['users']>;
type SignedIn = { userId: Id } | { refused: string; retryAfter?: number };

const ownerId = 'owner';
const nameOption = 'ownerName';
const invitationLasts = 7 * 24 * 60 * 60_000;
const mostUsers = 200;
/** How many logins are watched for guessing at once. */
const mostWatched = 2000;
const wrong = 'That username or password is not right.';

const invalid = (message: string) => new PluginFailure('invalid', message);
const gone = () => new PluginFailure('not_found', 'That user does not exist.');
const hashed = (token: string) => createHash('sha256').update(token).digest('hex');
const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

export interface UsersOptions {
  db: NetroBotDatabase;
  scopes: Scopes;
  activity: ActivityLog;
  sessions: Sessions;
  live: Live;
}

/** The people the owner added. They sign in like the owner, and see only what is shared with them. */
export class Users {
  /** One for each login, so that guessing at one slows down nobody else. */
  private readonly watched = new Map<string, Passwords>();

  constructor(private readonly options: UsersOptions) {}

  async list(scope: Scope): Promise<UserView[]> {
    const workspaceId = this.owner(scope);
    const { db } = this.options;
    const rows = await db
      .selectFrom('users')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .orderBy('name')
      .execute();
    const shares = await db
      .selectFrom('artefactShares')
      .innerJoin('artefacts', 'artefacts.id', 'artefactShares.artefactId')
      .select(['userId', 'artefactId as id', 'artefacts.name', 'access', 'ends'])
      .where('artefactShares.workspaceId', '=', workspaceId)
      .orderBy('artefacts.name')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      state: stateOf(row),
      ...(row.lastSeen !== null && { lastSeen: row.lastSeen }),
      artefacts: shares
        .filter(({ userId }) => userId === row.id)
        .map(({ id, name, access, ends }) => ({
          ...{ id, name, access },
          ...(ends !== null && { ends }),
        })),
    }));
  }

  async add(scope: Scope, given: { name: string; email: string }): Promise<Id> {
    const workspaceId = this.owner(scope);
    const { db } = this.options;
    const name = plain(given.name).slice(0, 60);
    const email = given.email.trim().toLowerCase();
    if (name === '') throw invalid('Give a name.');
    if (email.length > 200 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+$/.test(email)) {
      throw invalid('That is not an email address.');
    }
    const all = await db.selectFrom('users').select('email').execute();
    if (all.some((one) => one.email === email)) throw invalid('That user is there already.');
    if (all.length >= mostUsers) throw invalid('There are too many users.');
    const id = `user-${randomUUID()}`;
    await db
      .insertInto('users')
      .values({
        ...{ workspaceId, id, name, email, at: new Date().toISOString() },
        ...{ password: null, invitation: null, invitationEnds: null, lastSeen: null },
      })
      .execute();
    await this.record(scope, 'user.added', `Added the user ${name}`);
    return id;
  }

  /**
   * What goes in the link to choose a password. It works once, and the one before no longer does.
   * For someone who has a password already, it is how they get a new one.
   */
  async invite(scope: Scope, id: Id): Promise<{ user: UserRow; token: string; ends: string }> {
    const workspaceId = this.owner(scope);
    const user = await this.find(id);
    if (!user) throw gone();
    const token = randomBytes(32).toString('base64url');
    const ends = new Date(Date.now() + invitationLasts).toISOString();
    await this.options.db
      .updateTable('users')
      .set({ invitation: hashed(token), invitationEnds: ends })
      .where((is) => is.and({ workspaceId, id }))
      .execute();
    return { user, token, ends };
  }

  /** Signs them out everywhere. What they said stays. */
  async delete(scope: Scope, id: Id): Promise<void> {
    const workspaceId = this.owner(scope);
    const user = await this.find(id);
    if (!user) throw gone();
    const { db, sessions, live } = this.options;
    const shared = await db
      .selectFrom('artefactShares')
      .select('artefactId')
      .where((is) => is.and({ workspaceId, userId: id }))
      .execute();
    await db.transaction().execute(async (db) => {
      await db
        .deleteFrom('artefactShares')
        .where((is) => is.and({ workspaceId, userId: id }))
        .execute();
      await db
        .deleteFrom('users')
        .where((is) => is.and({ workspaceId, id }))
        .execute();
    });
    await sessions.endAll(id);
    this.watched.delete(user.email);
    for (const { artefactId } of shared) live.tell(artefactId, 'shares');
    await this.record(scope, 'user.removed', `Removed the user ${user.name}`);
  }

  /** How users see the owner. */
  async ownerName(): Promise<string> {
    return (await this.givenName()) ?? 'The owner';
  }

  givenName(): Promise<string | undefined> {
    return getOption<string>(this.options.db, 'home', nameOption);
  }

  async setOwnerName(scope: Scope, name: string): Promise<void> {
    const workspaceId = this.owner(scope);
    if (plain(name) === '') throw invalid('Give a name.');
    await setOption(this.options.db, workspaceId, nameOption, plain(name).slice(0, 60));
  }

  // For the users themselves.

  find(id: Id): Promise<UserRow | undefined> {
    return this.options.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
  }

  /** Who an invitation is for, if it still works. */
  async invited(token: string): Promise<UserRow> {
    const row = await this.options.db
      .selectFrom('users')
      .selectAll()
      .where('invitation', '=', hashed(token))
      .executeTakeFirst();
    if (!row?.invitationEnds || row.invitationEnds <= new Date().toISOString()) {
      throw new PluginFailure(
        'not_found',
        'This invitation no longer works. Ask the person who sent it for a new one.',
      );
    }
    return row;
  }

  async accept(token: string, password: string): Promise<Id> {
    const user = await this.invited(token);
    await this.setPassword(user, password, hashed(token));
    return user.id;
  }

  /** The same words for a login that does not exist, so that nobody finds out who is a user. */
  async signIn(given: { username: string; password: string }): Promise<SignedIn> {
    const email = given.username.trim().toLowerCase().slice(0, 200);
    const user = await this.options.db
      .selectFrom('users')
      .selectAll()
      .where('email', '=', email)
      .executeTakeFirst();
    const result = await this.passwords(email).check(this.place(user), {
      password: given.password,
    });
    if (result.ok && user?.password) return { userId: user.id };
    if (result.ok) return { refused: wrong };
    const { refused, retryAfter } = result;
    return {
      refused: refused.startsWith('Too many') ? refused : wrong,
      ...(retryAfter !== undefined && { retryAfter }),
    };
  }

  async changePassword(id: Id, current: string, password: string): Promise<SignedIn> {
    const user = await this.find(id);
    if (!user) throw gone();
    const result = await this.passwords(user.email).check(this.place(user), { password: current });
    if (!result.ok) return result;
    await this.setPassword(user, password);
    return { userId: id };
  }

  async seen(id: Id): Promise<void> {
    const now = Date.now();
    await this.options.db
      .updateTable('users')
      .set({ lastSeen: new Date(now).toISOString() })
      .where('id', '=', id)
      .where((is) =>
        is.or([
          is('lastSeen', 'is', null),
          is('lastSeen', '<', new Date(now - 60_000).toISOString()),
        ]),
      )
      .execute();
  }

  private async setPassword(user: UserRow, password: string, invitation?: string): Promise<void> {
    let saved: string | undefined;
    try {
      await this.passwords(user.email).set(
        {
          get: async () => undefined,
          set: async (value) => {
            saved = JSON.stringify(value);
          },
        },
        password,
      );
    } catch (error) {
      if (error instanceof PasswordRefused) throw invalid(error.message);
      throw error;
    }
    const { numUpdatedRows } = await this.options.db
      .updateTable('users')
      .set({ password: saved!, invitation: null, invitationEnds: null })
      .where('id', '=', user.id)
      // Two at once cannot both use the same invitation.
      .$if(invitation !== undefined, (query) => query.where('invitation', '=', invitation!))
      .executeTakeFirst();
    if (numUpdatedRows !== 1n) throw invalid('This invitation was used just now.');
    await this.options.sessions.endAll(user.id);
  }

  /** Without a password, nothing fits. The standard one of the owner must never work here. */
  private place(user: UserRow | undefined): PasswordPlace {
    const none = {
      salt: randomBytes(16).toString('hex'),
      hash: randomBytes(32).toString('hex'),
    };
    return {
      get: async () =>
        user?.password ? (JSON.parse(user.password) as { salt: string; hash: string }) : none,
      set: async () => undefined,
    };
  }

  private passwords(email: string): Passwords {
    const found = this.watched.get(email) ?? new Passwords();
    // The newest is last, and the oldest goes.
    this.watched.delete(email);
    this.watched.set(email, found);
    if (this.watched.size > mostWatched) this.watched.delete(this.watched.keys().next().value!);
    return found;
  }

  private owner(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId !== ownerId) throw new PluginFailure('not_allowed', 'Only the owner can do this.');
    return workspaceId;
  }

  private async record(scope: Scope, action: string, summary: string): Promise<void> {
    await this.options.activity.add(scope, {
      by: { type: 'user', id: ownerId },
      ...{ action, summary, result: 'done', decidedBy: { userId: ownerId } },
    });
  }
}

export const stateOf = ({
  password,
  invitationEnds,
}: Pick<UserRow, 'password' | 'invitationEnds'>): UserView['state'] =>
  password !== null
    ? 'joined'
    : invitationEnds !== null && invitationEnds > new Date().toISOString()
      ? 'invited'
      : 'expired';
