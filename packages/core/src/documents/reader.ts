import { Worker } from 'node:worker_threads';
import type { Extracted } from './extract.js';

export type Read = Extracted | { problem: string };

const longest = 30_000;
const idle = 60_000;

/** Gets the words out of one document at a time, and gives up on one that takes too long. */
export class Reader {
  private worker: Worker | undefined;
  private last: Promise<unknown> = Promise.resolve();
  /** Ends the one that is being read. */
  private answer: ((read: Read) => void) | undefined;
  private resting: NodeJS.Timeout | undefined;
  private stopped = false;

  read(name: string, bytes: Uint8Array): Promise<Read> {
    const next = this.last.then(() => this.one(name, bytes));
    this.last = next;
    return next;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.resting);
    await this.worker?.terminate();
  }

  private one(name: string, bytes: Uint8Array): Promise<Read> {
    clearTimeout(this.resting);
    if (this.stopped) return Promise.resolve({ problem: 'NetroBot was stopped.' });
    const worker = (this.worker ??= this.start());
    return new Promise((done) => {
      const timer = setTimeout(() => {
        this.drop(worker);
        this.answer?.({ problem: 'It took too long to read.' });
      }, longest);
      this.answer = (read) => {
        clearTimeout(timer);
        this.answer = undefined;
        this.resting = setTimeout(() => this.drop(worker), idle);
        this.resting.unref();
        done(read);
      };
      worker.postMessage({ name, bytes });
    });
  }

  private drop(worker: Worker) {
    if (this.worker === worker) this.worker = undefined;
    void worker.terminate();
  }

  private start(): Worker {
    const worker = new Worker(new URL('./worker.js', import.meta.url), {
      // Nothing it needs is there, and a document must not get at it.
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 512 },
      stderr: true,
      stdout: true,
    });
    const broken = () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.answer?.({ problem: 'It could not be read.' });
    };
    worker.on('message', (read: Read) => {
      if (this.worker === worker) this.answer?.(read);
    });
    worker.on('error', broken);
    worker.on('exit', broken);
    worker.unref();
    return worker;
  }
}
