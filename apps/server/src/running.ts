import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const file = (root: string) => join(root, 'running.lock');

/**
 * Says that NetroBot is running on a data folder, until the returned function is called. The lock
 * is one of the computer's own, by way of SQLite, so it is also gone when the program is killed.
 */
export function markRunning(root: string): () => void {
  let lock: DatabaseSync | undefined;
  try {
    lock = new DatabaseSync(file(root));
    lock.exec('BEGIN EXCLUSIVE');
  } catch {
    // Another one has it, or this disk has no locks. NetroBot works without it.
    lock?.close();
    return () => {};
  }
  return () => lock.isOpen && lock.close();
}

/** If NetroBot is running on a data folder, here or in another program. */
export function isRunning(root: string): boolean {
  if (!existsSync(file(root))) return false;
  const lock = new DatabaseSync(file(root));
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return false;
  } catch (error) {
    // SQLITE_BUSY
    return (error as { errcode?: number }).errcode === 5;
  } finally {
    lock.close();
  }
}
