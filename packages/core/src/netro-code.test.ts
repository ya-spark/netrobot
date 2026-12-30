import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Json, Permission, Scope } from '@netro-runtime/contracts';
import { dataFolder, NetroBot, originals, type PluginPackage, readPackages } from '@netrobot/core';
import { afterEach, beforeEach, expect, test } from 'vitest';

const at = (path: string) => new URL(`../../../plugins/tools/netro-code/${path}`, import.meta.url);

let root: string;
let work: string;
let netrobot: NetroBot;
let person: Scope;
let scope: Scope;
let use: (call: string, tool: string, input: object) => Promise<Json>;

/** NetroBot with the real plugin, which starts a pretend Netro Code. */
async function start(pretend = '', patience = 20_000) {
  const packages = [
    ...(await originals()),
    ...(await readPackages(fileURLToPath(new URL('../test-plugins/good/', import.meta.url)), {
      bundled: true,
    })),
  ].filter((item): item is PluginPackage => 'manifest' in item);
  const options = {
    command: process.execPath,
    args: [fileURLToPath(at('test/pretend-netro.mjs'))],
    env: { PRETEND: pretend },
    patience,
  };
  await writeFile(
    join(root, `plugin${pretend}.mjs`),
    `import { netroCodeTools } from '${at('dist/index.js').href}';
     let made;
     export default { type: 'tools', async start(core) {
       made = netroCodeTools(core, ${JSON.stringify(options)});
       await core.events.on('job.finished', (_scope, { jobId }) => made.jobEnded(jobId));
       return made.tools;
     }, stop: () => made.stop() };`,
  );
  const own = packages.find(({ manifest }) => manifest.id === 'netro-code')!;
  Object.assign(own, {
    folder: root,
    manifest: { ...own.manifest, entry: `./plugin${pretend}.mjs` },
  });
  netrobot = await NetroBot.start({ folder: dataFolder(join(root, 'data')), packages });
  person = netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
  const gateways = await netrobot.plugins.use('gateways');
  const { id } = await gateways.save(person, {
    ...{ name: 'Code', tools: [{ pluginId: 'netro-code' }] },
  });
  const agent = await (
    await netrobot.plugins.use('agents')
  ).create(person, {
    ...{ name: 'Worker', role: '', instructions: 'Help.', gatewayIds: [id], skillIds: [] },
    model: { pluginId: 'example-models', model: 'echo' },
  });
  scope = netrobot.scopes.make({ workspaceId: 'home', agentId: agent.id, jobId: 'j' });
  use = (call, tool, input) => gateways.call(scope, { id: call, tool, input: input as Json });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-'));
  work = join(root, 'shop');
  await mkdir(work);
  await writeFile(join(work, 'a.txt'), 'one\n');
});
afterEach(async () => {
  await netrobot.stop();
  await rm(root, { recursive: true, maxRetries: 10, retryDelay: 100 });
});

const waits = { code: 'needs_approval' };
async function answer(yes: boolean, edited?: Json) {
  const [waiting] = await netrobot.rules.waiting(person);
  const { approvalId, action } = waiting!;
  await netrobot.rules.answer(person, approvalId, yes ? 'allow' : 'deny', undefined, edited);
  return action;
}
const content = () => readFile(join(work, 'a.txt'), 'utf8');

test('each question of Netro Code waits for the person', async () => {
  await start();
  const input = { folder: work, task: 'Make it two' };
  const call = () => use('1', 'code_task', input);
  await expect(call()).rejects.toMatchObject(waits);
  expect(await answer(true)).toMatchObject({
    ...{ name: 'netro-code.start', effect: 'run' },
    details: { folder: work, task: 'Make it two', mode: 'ask' },
  });
  await expect(call()).rejects.toMatchObject(waits);
  // Asking again changes nothing.
  await expect(call()).rejects.toMatchObject(waits);
  expect(await content()).toBe('one\n');
  const change = await answer(true);
  expect(change).toMatchObject({
    ...{ name: 'netro-code.change', effect: 'run', targets: { folder: [work] } },
    summary: 'Netro Code: Change a.txt?',
    details: { change: expect.stringContaining('-one\n+two') as string },
  });
  await expect(call()).rejects.toMatchObject(waits);
  expect(await content()).toBe('two\n');
  expect(await answer(false)).toMatchObject({
    ...{ name: 'netro-code.run', effect: 'run' },
    details: { what: '  npm test' },
  });
  expect(await call()).toEqual({
    ...{ status: 'done', chat: 's1', changed: ['a.txt'], answer: 'ask, change yes, run no' },
  });
  expect(await netrobot.rules.waiting(person)).toEqual([]);
});

test('a rule for changes in the folder covers no command, and an edited answer is a no', async () => {
  await start();
  const keep: Pick<Permission, 'agentId' | 'action' | 'only'> = {
    ...{ agentId: 'every', action: 'netro-code.change', only: { folder: [work] } },
  };
  const call = () => use('1', 'code_task', { folder: work, task: 'Make it two' });
  await expect(call()).rejects.toMatchObject(waits);
  await answer(true);
  await expect(call()).rejects.toMatchObject(waits);
  const [change] = await netrobot.rules.waiting(person);
  await netrobot.rules.answer(person, change!.approvalId, 'allow', keep);
  await expect(call()).rejects.toMatchObject(waits);
  await answer(true, { folder: work, what: 'rm -rf .' });
  expect(JSON.stringify(await call())).toContain('change yes, run no');

  // The next task may change files, and still asks about the command.
  await writeFile(join(work, 'a.txt'), 'one\n');
  const next = () => use('2', 'code_task', { folder: work, task: 'Again', chat: 's1' });
  await expect(next()).rejects.toMatchObject(waits);
  await answer(true);
  await expect(next()).rejects.toMatchObject(waits);
  expect(await content()).toBe('two\n');
  expect(await answer(true)).toMatchObject({ name: 'netro-code.run' });
  expect(JSON.stringify(await next())).toContain('change yes, run yes');
});

test('a long task can be waited for, and ends with the job', async () => {
  // So short that it is over before the program has started.
  await start('', 1);
  const call = () => use('1', 'code_task', { folder: work, task: 'Take long' });
  await expect(call()).rejects.toMatchObject(waits);
  await answer(true);
  expect(JSON.stringify(await call())).toContain('"chat":"s1"');
  expect(JSON.stringify(await use('2', 'wait_for_code_task', { chat: 's1' }))).toContain('working');
  await expect(use('3', 'code_task', { folder: work, task: 'Another' })).rejects.toThrow(
    'already working',
  );
  netrobot.events.emit(scope, 'job.finished', { jobId: 'j', status: 'stopped' });
  await expect
    .poll(() => use('4', 'wait_for_code_task', { chat: 's1' }).catch(String))
    .toContain('No task with that chat');
});

test('it says why Netro Code cannot work', async () => {
  for (const [at, [pretend, words]] of [
    ['unset', 'netro code --setup'],
    ['broken', 'has this project open'],
  ].entries()) {
    await start(pretend);
    const call = () => use(`w${at}`, 'code_task', { folder: work, task: 'Make it two' });
    await expect(call()).rejects.toMatchObject(waits);
    await answer(true);
    await expect(call()).rejects.toThrow(words);
    if (at === 0) await netrobot.stop();
  }
  await expect(use('x', 'code_task', { folder: 'shop', task: 'x' })).rejects.toThrow('whole path');
});
