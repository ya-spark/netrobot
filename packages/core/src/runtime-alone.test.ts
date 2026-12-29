import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';

const program = fileURLToPath(new URL('../test-programs/runtime-alone.mjs', import.meta.url));
let data: string;
let child: ChildProcess | undefined;

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'tiny-'));
});
afterEach(async () => {
  child?.kill('SIGKILL');
  await rm(data, { recursive: true, maxRetries: 10 });
});

/** Runs one step, and gives back what it reports. */
async function run(...args: string[]) {
  child = fork(program, args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const early = once(child, 'exit').then(([code]) => {
    throw new Error(`It ended too early, with ${code}.`);
  });
  early.catch(() => undefined);
  const [report] = await Promise.race([once(child, 'message'), early]);
  return report as Record<string, never>;
}

// What lets another product, such as a command line tool, be built on the runtime.
test.each(['langgraph', 'strands'])(
  'the runtime runs an agent without the rest of NetroBot, on %s',
  async (framework) => {
    const { job, tables } = (await run('ask', data, framework)) as unknown as {
      job: { id: string; chatId: string };
      tables: string[];
    };
    for (const name of ['sessions', 'schedules', 'senders', 'libraries']) {
      expect(tables).not.toContain(name);
    }

    // The program is cut off while the action waits for a yes.
    const ended = once(child!, 'exit');
    child!.kill('SIGKILL');
    await ended;

    const where = JSON.stringify({ jobId: job.id, chatId: job.chatId });
    const { chat, done } = await run('allow', data, framework, where);
    expect(chat).toEqual([
      expect.stringMatching(/^use /),
      expect.stringMatching(/^You said: use /),
    ]);
    expect(done).toEqual([expect.stringMatching(/^Use "(account|fail)" from Example tools: /)]);
  },
  30_000,
);
