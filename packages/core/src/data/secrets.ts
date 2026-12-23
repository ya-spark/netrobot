import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type Id, PluginFailure } from '@netrobot/contracts';
import type { Database } from './database.js';
import { Redactor } from './redact.js';

export interface SecretPlace {
  workspaceId: Id;
  pluginId: string;
  name: string;
}

const version = 1;
const nonceLength = 12;
const tagLength = 16;

/**
 * Passwords and keys, encrypted with a main key that is kept in a file of its own. The key does
 * not depend on the owner's password, so a forgotten password never costs data.
 */
export class Secrets {
  readonly redactor = new Redactor();

  private constructor(
    private readonly db: Database,
    private readonly key: Buffer,
  ) {}

  /** Also reads every secret once, so that all of them are kept out of the logs from the start. */
  static async open(db: Database, keyFile: string): Promise<Secrets> {
    const rows = await db.selectFrom('secrets').selectAll().execute();
    const secrets = new Secrets(db, await mainKey(keyFile, rows.length === 0));
    for (const { value, ...place } of rows) {
      secrets.redactor.hide(secrets.decrypt(place, Buffer.from(value)));
    }
    return secrets;
  }

  async get(place: SecretPlace): Promise<string | undefined> {
    const row = await this.db
      .selectFrom('secrets')
      .select('value')
      .where('workspaceId', '=', place.workspaceId)
      .where('pluginId', '=', place.pluginId)
      .where('name', '=', place.name)
      .executeTakeFirst();
    return row && this.decrypt(place, Buffer.from(row.value));
  }

  async set(place: SecretPlace, secret: string): Promise<void> {
    this.redactor.hide(secret);
    const { workspaceId, pluginId, name } = place;
    const value = this.encrypt(place, secret);
    await this.db
      .insertInto('secrets')
      .values({ workspaceId, pluginId, name, value })
      .onConflict((conflict) =>
        conflict.columns(['workspaceId', 'pluginId', 'name']).doUpdateSet({ value }),
      )
      .execute();
  }

  async delete({ workspaceId, pluginId, name }: SecretPlace): Promise<void> {
    await this.db
      .deleteFrom('secrets')
      .where('workspaceId', '=', workspaceId)
      .where('pluginId', '=', pluginId)
      .where('name', '=', name)
      .execute();
  }

  /** Only the names, so that a screen can show what is set. */
  async names({ workspaceId, pluginId }: Omit<SecretPlace, 'name'>): Promise<string[]> {
    const rows = await this.db
      .selectFrom('secrets')
      .select('name')
      .where('workspaceId', '=', workspaceId)
      .where('pluginId', '=', pluginId)
      .orderBy('name')
      .execute();
    return rows.map(({ name }) => name);
  }

  private encrypt(place: SecretPlace, secret: string): Buffer {
    const nonce = randomBytes(nonceLength);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce).setAAD(label(place));
    const text = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([version]), nonce, cipher.getAuthTag(), text]);
  }

  private decrypt(place: SecretPlace, value: Buffer): string {
    try {
      if (value[0] !== version) throw new Error(`Unknown version ${value[0]}`);
      const nonce = value.subarray(1, 1 + nonceLength);
      const tag = value.subarray(1 + nonceLength, 1 + nonceLength + tagLength);
      const text = value.subarray(1 + nonceLength + tagLength);
      const decipher = createDecipheriv('aes-256-gcm', this.key, nonce, {
        authTagLength: tagLength,
      });
      decipher.setAAD(label(place)).setAuthTag(tag);
      return Buffer.concat([decipher.update(text), decipher.final()]).toString('utf8');
    } catch (cause) {
      throw new PluginFailure(
        'failed',
        'A saved password or key cannot be opened. The main key does not belong to this data.',
        { cause },
      );
    }
  }
}

/** Ties a secret to its place, so that moving it to another plugin makes it unreadable. */
function label({ workspaceId, pluginId, name }: SecretPlace): Buffer {
  return Buffer.from(JSON.stringify([workspaceId, pluginId, name]));
}

async function mainKey(file: string, mayMake: boolean): Promise<Buffer> {
  try {
    const key = Buffer.from((await readFile(file, 'utf8')).trim(), 'base64');
    if (key.length !== 32) throw new PluginFailure('failed', `The main key in ${file} is damaged.`);
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!mayMake) {
    throw new PluginFailure(
      'failed',
      `The main key is missing from ${dirname(file)}, so saved passwords and keys cannot be opened.`,
    );
  }
  const key = randomBytes(32);
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(`${key.toString('base64')}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return key;
}
