import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { singleTypes } from '@netrobot/contracts';
import { type Database, openDatabase, type Steps } from './data/database.js';
import { type DataFolder, prepareFolder } from './data/folder.js';
import { everywhere, getOption, setOption } from './data/options.js';
import type { Tables } from './data/tables.js';
import type { PluginPackage } from './packages.js';

const codeOption = 'recovery.code';
export const offOption = 'plugins.off';

/** No letters that look like a number, or like each other. */
const letters = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Plugins the owner has turned off. */
export async function turnedOff(db: Database): Promise<string[]> {
  return (await getOption<string[]>(db, everywhere, offOption)) ?? [];
}

/** One transaction, so that a crash leaves either the old plugin in use or the new one. */
export async function activate(
  db: Database,
  { slot, dataSet, ...rest }: Omit<Tables['activations'], 'seq' | 'state' | 'at'>,
): Promise<void> {
  const at = new Date().toISOString();
  const row = { ...rest, slot, state: 'active', at } as const;
  await db.transaction().execute(async (inside) => {
    await inside
      .updateTable('activations')
      .set({ state: 'kept', at })
      .where((is) => is.and({ slot, state: 'active' }))
      .execute();
    await inside
      .insertInto('activations')
      .values({ ...row, dataSet })
      .onConflict((conflict) => conflict.column('dataSet').doUpdateSet(row))
      .execute();
  });
}

/**
 * Brings the product back when its plugins cannot, not even the one for signing in. It uses no
 * plugin, and has a code of its own.
 */
export class Recovery {
  constructor(
    private readonly db: Database,
    private readonly packages: PluginPackage[],
  ) {}

  /** To be shown once. Only a hash is saved, and an earlier code stops working. */
  async newCode(): Promise<string> {
    const code = Array.from({ length: 20 }, () => letters[randomInt(letters.length)]).join('');
    await setOption(this.db, everywhere, codeOption, hash(code).toString('hex'));
    return code.match(/.{5}/g)!.join('-');
  }

  async hasCode(): Promise<boolean> {
    return (await getOption(this.db, everywhere, codeOption)) !== undefined;
  }

  /** The code is too long to guess, so wrong ones need no waiting time. */
  async accepts(code: string): Promise<boolean> {
    const saved = await getOption<string>(this.db, everywhere, codeOption);
    return saved !== undefined && timingSafeEqual(Buffer.from(saved, 'hex'), hash(tidy(code)));
  }

  /**
   * From the next start, only the plugins that came with the product run. What was added is turned
   * off and kept, with its data.
   */
  async restoreOriginals(): Promise<void> {
    const rows = await this.db
      .selectFrom('activations')
      .selectAll()
      .orderBy('at', 'desc')
      .execute();
    for (const { manifest, bundled } of this.packages) {
      const { id, type } = manifest;
      if (!bundled || !singleTypes.includes(type)) continue;
      const mine = rows.filter(({ pluginId }) => pluginId === id);
      if (mine.some(({ state }) => state === 'active')) continue;
      await activate(this.db, {
        slot: type,
        pluginId: id,
        dataSet: mine[0]?.dataSet ?? id,
        worked: mine[0]?.worked ?? 0,
        note: 'Brought back to the plugins that were here from the start.',
      });
    }
    const added = this.packages.filter(({ bundled }) => !bundled);
    const off = new Set([
      ...(await turnedOff(this.db)),
      ...added.map(({ manifest }) => manifest.id),
    ]);
    await setOption(this.db, everywhere, offOption, [...off]);
  }
}

/** For the command line, where no plugin runs. */
export async function withRecovery<T>(
  folder: DataFolder,
  packages: PluginPackage[],
  work: (recovery: Recovery) => Promise<T>,
  own?: Steps,
): Promise<T> {
  await prepareFolder(folder);
  const db = await openDatabase(folder.database, own);
  try {
    return await work(new Recovery(db, packages));
  } finally {
    await db.destroy();
  }
}

/** Forgives small letters, spaces, and letters that look like others. */
const tidy = (code: string) =>
  code
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1');

const hash = (code: string) => createHash('sha256').update(code).digest();
