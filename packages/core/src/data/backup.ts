import { open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import type { Database } from './database.js';

const keep = 5;

/**
 * Copies the database as it is now, while it stays in use. The copy is made before a change, and
 * only the last few are kept. It does not hold the main key.
 */
export async function backUp(db: Database, folder: string, reason: string): Promise<string> {
  const start = 'before-';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const path = join(folder, `${start}${stamp}-${reason}.db`);
  // SQLite accepts an empty file, and leaves its mode alone.
  await (await open(path, 'wx', 0o600)).close();
  await sql`vacuum into ${path}`.execute(db);
  const old = (await readdir(folder)).filter((name) => name.startsWith(start)).sort();
  for (const name of old.slice(0, -keep)) await rm(join(folder, name), { force: true });
  return path;
}
