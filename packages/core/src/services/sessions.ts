import { type SessionPlace, Sessions } from '@netro-auth/core';
import type { NetroBotDatabase } from '../product-data/database.js';

/** Who is signed in. Only the core can make a session, whatever plugin checks the password. */
export const sessionsIn = (db: NetroBotDatabase): Sessions => {
  const place: SessionPlace = {
    async add({ mustChange, ...session }) {
      const row = { ...session, mustChange: mustChange ? 1 : 0 };
      await db.insertInto('sessions').values(row).execute();
    },
    async get(id) {
      const query = db.selectFrom('sessions').selectAll().where('id', '=', id);
      const row = await query.executeTakeFirst();
      return row && { ...row, mustChange: row.mustChange === 1 };
    },
    async delete(id) {
      await db.deleteFrom('sessions').where('id', '=', id).execute();
    },
    async deleteAll(userId) {
      await db.deleteFrom('sessions').where('userId', '=', userId).execute();
    },
  };
  return new Sessions(place);
};
