import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

let lines: AsyncIterator<string> | undefined;

/** Asks on the terminal, without showing what is typed. */
export async function askPassword(question: string): Promise<string> {
  process.stdout.write(question);
  if (!lines) {
    const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
    const terminal = process.stdin.isTTY;
    const reader = createInterface({ input: process.stdin, output: hidden, terminal });
    reader.on('SIGINT', () => process.exit(130));
    lines = reader[Symbol.asyncIterator]();
  }
  const { value, done } = await lines.next();
  process.stdout.write('\n');
  // Nothing more to read, so there is nothing to keep waiting for.
  if (done) return '';
  return value;
}
