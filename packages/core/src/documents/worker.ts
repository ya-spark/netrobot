/** Reads documents away from the rest, so that a bad one can only stop this. */
import { parentPort } from 'node:worker_threads';
import { extract } from './extract.js';

parentPort!.on('message', async ({ name, bytes }: { name: string; bytes: Uint8Array }) => {
  try {
    parentPort!.postMessage(await extract(name, bytes));
  } catch (error) {
    parentPort!.postMessage({ problem: (error as Error).message });
  }
});
