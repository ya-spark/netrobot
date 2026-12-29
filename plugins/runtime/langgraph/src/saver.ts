import type { RunnableConfig } from '@langchain/core/runnables';
import {
  BaseCheckpointSaver,
  type Checkpoint,
  type CheckpointMetadata,
  type CheckpointTuple,
  type PendingWrite,
  WRITES_IDX_MAP,
} from '@langchain/langgraph-checkpoint';
import type { Query, Scope, Store } from '@netrobot/plugin-sdk';

type Packed = [string, string];
interface Saved {
  id: string;
  checkpoint: Packed;
  metadata: Packed;
}
interface Write {
  thread: string;
  checkpoint: string;
  task: string;
  channel: string;
  value: Packed;
}

/**
 * Keeps the state of a job in the product's own storage, so no other database is needed. Only the
 * newest checkpoint of each thread is kept, which is all that carrying on needs.
 */
export class StoreSaver extends BaseCheckpointSaver {
  constructor(
    private readonly store: Store,
    private readonly scope: Scope,
  ) {
    super();
  }

  private async pack(value: unknown): Promise<Packed> {
    const [type, bytes] = await this.serde.dumpsTyped(value);
    return [type, Buffer.from(bytes).toString('base64')];
  }

  private unpack<T>([type, data]: Packed): Promise<T> {
    return this.serde.loadsTyped(type, Buffer.from(data, 'base64')) as Promise<T>;
  }

  private async writes(thread: string): Promise<{ id: string; value: Write }[]> {
    const found: { id: string; value: Write }[] = [];
    const query: Query = { where: [{ field: 'thread', is: '=', value: thread }] };
    let after: string | undefined;
    do {
      const page = await this.store.find(this.scope, 'writes', {
        ...query,
        ...(after !== undefined && { after }),
      });
      found.push(...(page.items as unknown as typeof found));
      after = page.next;
    } while (after !== undefined);
    return found;
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const thread = config.configurable!['thread_id'] as string;
    const saved = (await this.store.get(this.scope, 'checkpoints', thread)) as Saved | undefined;
    if (!saved) return undefined;
    const pendingWrites = await Promise.all(
      (await this.writes(thread))
        .filter(({ value }) => value.checkpoint === saved.id)
        .map(
          async ({ value }) =>
            [value.task, value.channel, await this.unpack(value.value)] as [
              string,
              string,
              unknown,
            ],
        ),
    );
    return {
      config: { configurable: { thread_id: thread, checkpoint_ns: '', checkpoint_id: saved.id } },
      checkpoint: await this.unpack<Checkpoint>(saved.checkpoint),
      metadata: await this.unpack<CheckpointMetadata>(saved.metadata),
      pendingWrites,
    };
  }

  async *list(config: RunnableConfig): AsyncGenerator<CheckpointTuple> {
    const found = await this.getTuple(config);
    if (found) yield found;
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ): Promise<RunnableConfig> {
    const thread = config.configurable!['thread_id'] as string;
    const saved: Saved = {
      id: checkpoint.id,
      checkpoint: await this.pack(checkpoint),
      metadata: await this.pack(metadata),
    };
    await this.store.put(this.scope, 'checkpoints', thread, saved as never);
    for (const { id, value } of await this.writes(thread)) {
      if (value.checkpoint !== checkpoint.id) await this.store.delete(this.scope, 'writes', id);
    }
    return {
      configurable: { thread_id: thread, checkpoint_ns: '', checkpoint_id: checkpoint.id },
    };
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], task: string): Promise<void> {
    const thread = config.configurable!['thread_id'] as string;
    const checkpoint = config.configurable!['checkpoint_id'] as string;
    for (const [i, [channel, value]] of writes.entries()) {
      const index = WRITES_IDX_MAP[channel] ?? i;
      const id = JSON.stringify([thread, checkpoint, task, index]);
      // An ordinary write is kept as it was first made. The special ones can change.
      if (index >= 0 && (await this.store.get(this.scope, 'writes', id)) !== undefined) continue;
      const write: Write = {
        thread,
        checkpoint,
        task,
        channel: channel as string,
        value: await this.pack(value),
      };
      await this.store.put(this.scope, 'writes', id, write as never);
    }
  }

  async deleteThread(thread: string): Promise<void> {
    for (const { id } of await this.writes(thread)) {
      await this.store.delete(this.scope, 'writes', id);
    }
    await this.store.delete(this.scope, 'checkpoints', thread);
  }
}
