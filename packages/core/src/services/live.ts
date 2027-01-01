import type { Id } from '@netro-runtime/contracts';
import type { LiveEvent } from '@netrobot/api';

interface Watcher {
  /** One of the users, or the owner without a name. */
  user?: { id: Id; name: string };
  tell(event: LiveEvent): void;
}

/** Tells everyone who has an artefact open what changed, at once. */
export class Live {
  private readonly open = new Map<Id, Set<Watcher>>();

  /** Until what is given back is called. */
  watch(artefactId: Id, watcher: Watcher): () => void {
    const all = this.open.get(artefactId) ?? new Set();
    this.open.set(artefactId, all.add(watcher));
    if (watcher.user) this.tellHere(artefactId);
    else watcher.tell(this.here(artefactId));
    return () => {
      if (!all.delete(watcher)) return;
      if (all.size === 0) this.open.delete(artefactId);
      if (watcher.user) this.tellHere(artefactId);
    };
  }

  tell(artefactId: Id, type: 'content' | 'comments' | 'shares' | 'closed'): void {
    for (const watcher of [...(this.open.get(artefactId) ?? [])]) watcher.tell({ type });
  }

  private tellHere(artefactId: Id): void {
    for (const { user, tell } of this.open.get(artefactId) ?? []) {
      if (!user) tell(this.here(artefactId));
    }
  }

  private here(artefactId: Id): LiveEvent {
    const users = [...(this.open.get(artefactId) ?? [])].flatMap(({ user }) => user ?? []);
    return { type: 'here', names: [...new Map(users.map(({ id, name }) => [id, name])).values()] };
  }
}
