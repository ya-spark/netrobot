import { IndexFile, type Kept } from './index-file.js';
import { type Place, Places } from './places.js';
import { Reader } from './reader.js';

/** How far reading a folder has got. */
export interface Progress {
  files: number;
  left: number;
  /** There are more files than NetroBot reads. */
  more: boolean;
  problem?: string;
}

interface Entry extends Progress {
  running?: Promise<void>;
  /** Until then, what was found last time is new enough. */
  fresh: number;
  stopped: boolean;
}

/** Keeps the index the same as the documents. */
export class Shelf {
  readonly places: Places;
  readonly index: IndexFile;
  private readonly reader = new Reader();
  private readonly entries = new Map<string, Entry>();
  private stopped = false;

  constructor(options: { secret: string; index: string }) {
    this.places = new Places(options.secret);
    this.index = new IndexFile(options.index);
  }

  progress(place: Place): Progress {
    const { files, left, more, problem } = this.entry(place);
    return { files, left, more, ...(problem !== undefined && { problem }) };
  }

  /** Looks for what is new, changed or gone. It ends when everything has been read. */
  refresh(place: Place): Promise<void> {
    // The index must not be opened again.
    if (this.stopped) return Promise.resolve();
    const entry = this.entry(place);
    if (entry.running) return entry.running;
    if (Date.now() < entry.fresh) return Promise.resolve();
    entry.running = this.look(place, entry)
      .catch((error: Error) => {
        entry.problem = error.message;
        entry.left = 0;
      })
      .finally(() => delete entry.running);
    return entry.running;
  }

  /** Something in it was changed from here. */
  async changed(place: Place): Promise<void> {
    await this.entries.get(place.id)?.running;
    this.entry(place).fresh = 0;
    await this.refresh(place);
  }

  /** The text of one file as it is now. */
  async text(place: Place, path: string): Promise<Kept> {
    const { bytes, ...found } = await this.places.read(place, path);
    const kept = this.index.get(place.id, found);
    if (kept) return kept;
    const read = bytes ? await this.reader.read(path, bytes) : tooLarge;
    return 'problem' in read ? { text: '', cut: false, problem: read.problem } : read;
  }

  async forget(place: Place): Promise<void> {
    const entry = this.entry(place);
    entry.stopped = true;
    await entry.running;
    this.entries.delete(place.id);
    this.index.forget(place.id);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const entry of this.entries.values()) entry.stopped = true;
    await this.reader.stop();
    await Promise.all([...this.entries.values()].map(({ running }) => running));
    this.index.close();
  }

  private entry(place: Place): Entry {
    const found = this.entries.get(place.id);
    if (found) return found;
    const made: Entry = { files: 0, left: 0, more: false, fresh: 0, stopped: false };
    this.entries.set(place.id, made);
    return made;
  }

  private async look(place: Place, entry: Entry): Promise<void> {
    const start = Date.now();
    const { files, more } = await this.places.list(place);
    // Looking through a large folder on a slow disk is not done again at once.
    entry.fresh = Date.now() + Math.min(60_000, 5 * (Date.now() - start));
    delete entry.problem;
    if (entry.stopped) return;
    const before = new Map(this.index.all(place.id).map((file) => [file.path, file]));
    const changed = files.filter(({ path, size, modified }) => {
      const known = before.get(path);
      before.delete(path);
      return known?.size !== size || known.modified !== modified;
    });
    for (const path of before.keys()) this.index.remove(place.id, path);
    Object.assign(entry, { files: files.length, left: changed.length, more });
    for (const file of changed) {
      if (entry.stopped) return;
      const read = await this.places.read(place, file.path).catch(() => undefined);
      if (read) {
        const { bytes, ...found } = read;
        const words = bytes ? await this.reader.read(file.path, bytes) : tooLarge;
        if (entry.stopped) return;
        this.index.put(place.id, found, words);
      }
      entry.left--;
    }
  }
}

const tooLarge = { problem: 'It is too large to read.' };
