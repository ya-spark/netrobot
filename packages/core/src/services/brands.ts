import { randomUUID } from 'node:crypto';
import { type Id, PluginFailure, type Scope } from '@netro-runtime/contracts';
import type { ActivityLog, Scopes } from '@netro-runtime/core';
import type { Brand, BrandLook, UsedBrand } from '@netrobot/api';
import { cleanLook } from '../artefacts/brand.js';
import { type Picture, pictureType } from '../artefacts/pictures.js';
import type { NetroBotDatabase } from '../product-data/database.js';

const largestLogo = 3 * 1024 * 1024;
const mostBrands = 50;
const gone = () => new PluginFailure('not_found', 'That brand does not exist.');

export interface BrandsOptions {
  db: NetroBotDatabase;
  scopes: Scopes;
  activity: ActivityLog;
}

/** How what the person and their agents make looks. Each artefact keeps the one it got. */
export class Brands {
  constructor(private readonly options: BrandsOptions) {}

  async list(scope: Scope): Promise<Brand[]> {
    const workspaceId = this.person(scope);
    const { db } = this.options;
    const rows = await db
      .selectFrom('brands')
      .select(['id', 'name', 'look', 'usual', 'logoId'])
      .where('workspaceId', '=', workspaceId)
      .orderBy('at')
      .execute();
    return Promise.all(
      rows.map(async ({ id, name, look, usual, logoId }) => ({
        ...{ id, name, ...(JSON.parse(look) as BrandLook) },
        ...(logoId !== null && { logo: logoId }),
        isUsual: usual === 1,
        used: (await this.usedIn(workspaceId, id)).length,
      })),
    );
  }

  /** The artefacts that have it. */
  async usedIn(workspaceId: Id, id: Id): Promise<Id[]> {
    const rows = await this.options.db
      .selectFrom('artefacts')
      .select('id')
      .where('workspaceId', '=', workspaceId)
      .where('content', 'like', `%"brand":{"id":"${id}"%`)
      .execute();
    return rows.map((row) => row.id);
  }

  async save(scope: Scope, id: Id | undefined, given: { name: string }): Promise<Id> {
    const workspaceId = this.person(scope);
    const name = given.name.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (name === '') throw new PluginFailure('invalid', 'Give it a name.');
    const values = { name, look: JSON.stringify(cleanLook(given)) };
    const { db } = this.options;
    if (id !== undefined) {
      await this.one(workspaceId, id);
      await db
        .updateTable('brands')
        .set(values)
        .where((is) => is.and({ workspaceId, id }))
        .execute();
      await this.record(scope, `Changed the brand "${name}"`);
      return id;
    }
    const all = await this.list(scope);
    if (all.length >= mostBrands) throw new PluginFailure('invalid', 'These are too many brands.');
    const made = randomUUID();
    await db
      .insertInto('brands')
      .values({
        ...{ workspaceId, id: made, ...values, at: new Date().toISOString() },
        // The first one is for everything, or nobody would see what it does.
        usual: all.length === 0 ? 1 : 0,
        ...{ logoId: null, logoType: null, logo: null },
      })
      .execute();
    await this.record(scope, `Made the brand "${name}"`);
    return made;
  }

  /** Nothing takes the logo away. */
  async setLogo(scope: Scope, id: Id, bytes: Uint8Array | undefined): Promise<void> {
    const workspaceId = this.person(scope);
    await this.one(workspaceId, id);
    const type = bytes && pictureType(bytes);
    if (bytes && !type) {
      throw new PluginFailure('invalid', 'Only pictures that are PNG, JPEG or GIF can be used.');
    }
    if (bytes && bytes.length > largestLogo) {
      throw new PluginFailure('invalid', 'That logo is too large. The most is 3 MB.');
    }
    await this.options.db
      .updateTable('brands')
      .set({
        logoId: bytes ? randomUUID() : null,
        logoType: type ?? null,
        logo: bytes ?? null,
      })
      .where((is) => is.and({ workspaceId, id }))
      .execute();
  }

  async logo(scope: Scope, id: Id): Promise<Picture> {
    const { logo, logoType } = await this.one(this.person(scope), id);
    if (!logo || !logoType) throw new PluginFailure('not_found', 'It has no logo.');
    return { type: logoType, bytes: logo };
  }

  /** Makes it the one that new artefacts get, or with none that they get none. */
  async setUsual(scope: Scope, id: Id | null): Promise<void> {
    const workspaceId = this.person(scope);
    if (id !== null) await this.one(workspaceId, id);
    const { db } = this.options;
    await db.transaction().execute(async (db) => {
      await db
        .updateTable('brands')
        .set({ usual: 0 })
        .where('workspaceId', '=', workspaceId)
        .execute();
      if (id === null) return;
      await db
        .updateTable('brands')
        .set({ usual: 1 })
        .where((is) => is.and({ workspaceId, id }))
        .execute();
    });
  }

  /** What was made with it stays as it is. */
  async delete(scope: Scope, id: Id): Promise<void> {
    const workspaceId = this.person(scope);
    const { name } = await this.one(workspaceId, id);
    await this.options.db
      .deleteFrom('brands')
      .where((is) => is.and({ workspaceId, id }))
      .execute();
    await this.record(scope, `Deleted the brand "${name}"`);
  }

  /** As an artefact takes it, with a copy of the logo. With no id it is the usual one, if any. */
  async forArtefact(
    workspaceId: Id,
    id?: Id,
  ): Promise<{ brand: UsedBrand; logo?: Picture & { id: Id; name: string } } | undefined> {
    const row = await this.options.db
      .selectFrom('brands')
      .selectAll()
      .where((is) => is.and({ workspaceId, ...(id === undefined ? { usual: 1 } : { id }) }))
      .executeTakeFirst();
    if (!row) {
      if (id !== undefined) throw gone();
      return undefined;
    }
    const logoId = randomUUID();
    const logo = row.logo &&
      row.logoType && { id: logoId, name: 'logo', type: row.logoType, bytes: row.logo };
    return {
      brand: {
        ...{ id: row.id, name: row.name, ...cleanLook(JSON.parse(row.look)) },
        ...(logo && { logo: logoId }),
      },
      ...(logo && { logo }),
    };
  }

  private async one(workspaceId: Id, id: Id) {
    const row = await this.options.db
      .selectFrom('brands')
      .selectAll()
      .where((is) => is.and({ workspaceId, id }))
      .executeTakeFirst();
    if (!row) throw gone();
    return row;
  }

  private async record(scope: Scope, summary: string): Promise<void> {
    const { userId } = this.options.scopes.check(scope);
    await this.options.activity.add(scope, {
      by: { type: 'user', id: userId! },
      ...{ action: 'brands.changed', summary, result: 'done', decidedBy: { userId: userId! } },
    });
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can change your brands.');
    }
    return workspaceId;
  }
}
