import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { type FileInfo, type Files, type Id, PluginFailure, type Scope } from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import type { Scopes } from './scopes.js';

/** Uploads and documents. On disk each one is named by its id, and never by what a user typed. */
export class PluginFiles implements Files {
  constructor(
    private readonly db: Database,
    private readonly scopes: Scopes,
    private readonly folder: string,
    private readonly pluginId: string,
  ) {}

  async save(
    scope: Scope,
    { name, type }: { name: string; type: string },
    content: AsyncIterable<Uint8Array>,
  ): Promise<FileInfo> {
    const { workspaceId, agentId, userId } = this.scopes.check(scope);
    const id = randomUUID();
    const unfinished = join(this.folder, `${id}.part`);
    let bytes = 0;
    try {
      const file = await open(unfinished, 'wx', 0o600);
      try {
        for await (const part of content) {
          await file.write(part);
          bytes += part.length;
        }
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(unfinished, join(this.folder, id));
    } catch (error) {
      await rm(unfinished, { force: true });
      throw error;
    }
    const madeBy = agentId ?? userId ?? this.pluginId;
    const info: FileInfo = { id, name, type, bytes, madeBy, at: new Date().toISOString() };
    await this.db
      .insertInto('files')
      .values({ ...info, workspaceId })
      .execute();
    return info;
  }

  async info(scope: Scope, id: Id): Promise<FileInfo | undefined> {
    const { workspaceId } = this.scopes.check(scope);
    return this.db
      .selectFrom('files')
      .select(['id', 'name', 'type', 'bytes', 'madeBy', 'at'])
      .where((is) => is.and({ workspaceId, id }))
      .executeTakeFirst();
  }

  async *read(scope: Scope, id: Id): AsyncIterable<Uint8Array> {
    const info = await this.info(scope, id);
    if (!info) throw new PluginFailure('not_found', 'That file does not exist.');
    // The id is one that `save` made, so it cannot lead to another folder.
    yield* createReadStream(join(this.folder, info.id)) as AsyncIterable<Uint8Array>;
  }

  async delete(scope: Scope, id: Id): Promise<void> {
    const info = await this.info(scope, id);
    if (!info) return;
    await this.db.deleteFrom('files').where('id', '=', info.id).execute();
    await rm(join(this.folder, info.id), { force: true });
  }
}
