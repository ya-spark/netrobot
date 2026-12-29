import { createHash, randomBytes } from 'node:crypto';
import type { Id } from '@netro-runtime/contracts';
import type { NetroBotDatabase } from '../product-data/database.js';

const lasts = 30 * 24 * 60 * 60_000;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export interface Session {
  userId: Id;
  /** Only a new password is allowed. */
  mustChange: boolean;
}

/** Who is signed in. Only the core can make a session, whatever plugin checks the password. */
export class Sessions {
  constructor(private readonly db: NetroBotDatabase) {}

  /** Gives what the browser is to hold. Only its hash is saved. */
  async create(userId: Id, mustChange: boolean): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.db
      .insertInto('sessions')
      .values({
        id: hash(token),
        userId,
        mustChange: mustChange ? 1 : 0,
        expires: new Date(Date.now() + lasts).toISOString(),
      })
      .execute();
    return token;
  }

  async find(token: string): Promise<Session | undefined> {
    const row = await this.db
      .selectFrom('sessions')
      .selectAll()
      .where('id', '=', hash(token))
      .where('expires', '>', new Date().toISOString())
      .executeTakeFirst();
    return row && { userId: row.userId, mustChange: row.mustChange === 1 };
  }

  async end(token: string): Promise<void> {
    await this.db.deleteFrom('sessions').where('id', '=', hash(token)).execute();
  }

  async endAll(userId: Id): Promise<void> {
    await this.db.deleteFrom('sessions').where('userId', '=', userId).execute();
  }
}
