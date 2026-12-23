import type { Id } from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import { setOption } from '../data/options.js';

const name = 'paused';

/** Pause everything. Kept by the core, so it works even if a plugin does not listen. */
export class Pause {
  private constructor(
    private readonly db: Database,
    private readonly paused: Set<Id>,
  ) {}

  static async open(db: Database): Promise<Pause> {
    const rows = await db
      .selectFrom('options')
      .select('workspaceId')
      .where((is) => is.and({ name, value: 'true' }))
      .execute();
    return new Pause(db, new Set(rows.map(({ workspaceId }) => workspaceId)));
  }

  isOn(workspaceId: Id): boolean {
    return this.paused.has(workspaceId);
  }

  /** A pause counts from this moment, even while it is still being saved. */
  async set(workspaceId: Id, paused: boolean): Promise<void> {
    if (paused) this.paused.add(workspaceId);
    await setOption(this.db, workspaceId, name, paused);
    if (!paused) this.paused.delete(workspaceId);
  }
}
