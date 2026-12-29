import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { PluginFailure } from '@netrobot/contracts';
import { unzipSync, zipSync } from 'fflate';
import { sql } from 'kysely';
import { connect, type Database } from './database.js';
import { type DataFolder, prepareFolder } from './folder.js';
import { Secrets } from './secrets.js';

/** What is the user's. Never the main key, older backups or logs. */
const kept = ['files', 'libraries', 'plugins', 'plugin-data', 'skills'] as const;

async function walk(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return entry.name === '.incoming' ? [] : walk(path);
      return entry.isFile() ? [path] : [];
    }),
  );
  return found.flat();
}

/** One file with everything, made while the product runs. Gives its path. */
export async function snapshot(db: Database, folder: DataFolder, to: string): Promise<string> {
  await mkdir(to, { recursive: true });
  const copy = join(folder.backups, `.copy-${randomUUID()}.db`);
  const entries: Record<string, Uint8Array> = {};
  try {
    await sql`vacuum into ${copy}`.execute(db);
    entries[basename(folder.database)] = await readFile(copy);
  } finally {
    await rm(copy, { force: true });
  }
  for (const part of kept) {
    for (const path of await walk(join(folder.root, part))) {
      entries[relative(folder.root, path).split(sep).join('/')] = await readFile(path);
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const path = join(to, `${folder.name}-backup-${stamp}.zip`);
  // Written under another name first, so that a half-written file is never taken for a backup.
  await writeFile(`${path}.part`, zipSync(entries, { level: 6 }), { mode: 0o600 });
  await rename(`${path}.part`, path);
  return path;
}

/** The backups that a product made in a folder, newest first. */
export async function snapshots(folder: string, name: string): Promise<string[]> {
  const found = await readdir(folder).catch(() => []);
  return found
    .filter((file) => file.startsWith(`${name}-backup-`) && file.endsWith('.zip'))
    .sort()
    .reverse();
}

export async function prune(folder: string, name: string, keep: number): Promise<void> {
  for (const file of (await snapshots(folder, name)).slice(keep)) {
    await rm(join(folder, file), { force: true });
  }
}

/**
 * Puts a backup in place of the data. Only while the product is stopped. Passwords and keys that
 * this computer's main key cannot open are taken out, and have to be typed again.
 */
export async function restore(file: string, folder: DataFolder): Promise<{ lostKeys: boolean }> {
  const entries = unzipSync(await readFile(file));
  const inside = basename(folder.database);
  if (!entries[inside])
    throw new PluginFailure('invalid', 'This is not a backup that can be used here.');
  await prepareFolder(folder);
  const fresh = join(folder.root, `.restoring-${randomUUID()}`);
  for (const [path, bytes] of Object.entries(entries)) {
    const to = resolve(fresh, path);
    const part = path.split('/')[0]!;
    const known = path === inside || (kept as readonly string[]).includes(part);
    if (!known || !to.startsWith(fresh + sep)) {
      throw new PluginFailure('invalid', 'This backup is damaged or was changed.');
    }
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await writeFile(to, bytes, { mode: 0o600 });
  }
  for (const extra of ['', '-wal', '-shm']) await rm(folder.database + extra, { force: true });
  await rename(join(fresh, inside), folder.database);
  for (const part of kept) {
    await rm(join(folder.root, part), { recursive: true, force: true });
    await rename(join(fresh, part), join(folder.root, part)).catch(() => undefined);
  }
  await rm(fresh, { recursive: true, force: true });
  await prepareFolder(folder);
  const db = connect(folder.database);
  try {
    await Secrets.open(db, folder.key);
    return { lostKeys: false };
  } catch {
    await db.deleteFrom('secrets').execute();
    return { lostKeys: true };
  } finally {
    await db.destroy();
  }
}
