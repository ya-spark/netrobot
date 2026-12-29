import type { Kysely } from 'kysely';
import {
  type Database,
  type DataFolder,
  openDatabase as open,
  type PluginPackage,
  type Recovery,
  withRecovery as recover,
} from '@netro-runtime/core';
import { migrations } from './migrations/index.js';
import type { NetroBotTables } from './tables.js';

export type NetroBotDatabase = Kysely<NetroBotTables>;

/** The same database, with the tables that only NetroBot has. */
export const withOwnTables = (db: Database) => db as unknown as NetroBotDatabase;

/** Opens NetroBot's database, and brings it up to date. */
export const openDatabase = (path: string): Promise<Database> => open(path, migrations);

/** For the command line, where no plugin runs. */
export const withRecovery = <T>(
  folder: DataFolder,
  packages: PluginPackage[],
  work: (recovery: Recovery) => Promise<T>,
): Promise<T> => recover(folder, packages, work, migrations);
