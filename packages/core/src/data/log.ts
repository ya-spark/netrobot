import { appendFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@netrobot/contracts';

export type Level = 'info' | 'warn' | 'error';
export type Log = (level: Level, source: string, message: string, data?: Json) => void;

export interface LogOptions {
  folder: string;
  /** What the files are called. */
  name: string;
  /** Takes out passwords and keys. */
  clean: (text: string) => string;
  /** Bytes in one file. */
  size?: number;
  /** Full files to keep. */
  keep?: number;
}

/**
 * The technical log, for finding faults: one line of JSON for each entry. The oldest are thrown
 * away. What agents did is kept in the activity history instead.
 */
export function openLog({ folder, name, clean, size = 5_000_000, keep = 4 }: LogOptions): Log {
  const file = (number: number) =>
    join(folder, number === 0 ? `${name}.log` : `${name}.${number}.log`);
  let written = statSync(file(0), { throwIfNoEntry: false })?.size ?? 0;

  return (level, source, message, data) => {
    const line = `${clean(JSON.stringify({ at: new Date().toISOString(), level, source, message, data }))}\n`;
    try {
      if (written > 0 && written + line.length > size) {
        for (let number = keep - 1; number >= 0; number--) {
          if (statSync(file(number), { throwIfNoEntry: false })) {
            renameSync(file(number), file(number + 1));
          }
        }
        written = 0;
      }
      appendFileSync(file(0), line, { mode: 0o600 });
      written += line.length;
    } catch (error) {
      // A full disk must not stop the product.
      console.error('The technical log cannot be written.', (error as Error).message);
    }
  };
}
