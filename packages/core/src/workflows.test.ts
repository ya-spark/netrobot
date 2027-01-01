import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  originals,
  type PluginPackage,
  readPackages,
} from '@netrobot/core';
import type { WorkflowRun, WorkflowStep } from '@netrobot/api';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
let agentId: string;

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const real = ['gateways', 'safety', 'automation'];

async function start() {
  const good = await readPackages(root('../test-plugins/good/'), { bundled: true });
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...good
        .filter((item): item is PluginPackage => 'manifest' in item)
        .filter(({ manifest }) => !real.includes(manifest.type)),
      ...(await originals())
        .filter((item): item is PluginPackage => 'manifest' in item)
        .filter(({ manifest }) => real.includes(manifest.type)),
    ],
  });
}

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  await start();
  const args = [root('../test-plugins/good/tools/example-tools/server.mjs')];
  const added = { name: 'Mine', command: process.execPath, args };
  const pluginId = await netrobot.connections.add(person(), added);
  await netrobot.connections.setEffect(person(), pluginId, 'echo', 'read');
  const gateways = await netrobot.plugins.use('gateways');
  const { id } = await gateways.save(person(), { name: 'Mine', tools: [{ pluginId }] });
  const made = await (
    await netrobot.plugins.use('agents')
  ).create(person(), {
    name: 'Worker',
    role: '',
    instructions: 'Help.',
    model: { pluginId: 'example-models', model: 'echo' },
    gatewayIds: [id],
    skillIds: [],
  });
  agentId = made.id;
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const make = (steps: WorkflowStep[], name = 'Post') =>
  netrobot.workflows.save(person(), { name, steps });
const last = async (): Promise<WorkflowRun> =>
  (await netrobot.workflows.list(person()))[0]!.runs[0]!;
const reaches = (state: Partial<WorkflowRun>) =>
  vi.waitFor(async () => expect(await last()).toMatchObject(state), 10_000);
const echo = (text: string): WorkflowStep => ({
  type: 'tool',
  agentId,
  tool: 'echo',
  input: { text },
});
const run = (id: string, input?: string) =>
  netrobot.workflows.run(person(), id, { from: 'person', ...(input && { input }) });

test('each step gets what the step before gave, in the same order every time', async () => {
  const id = await make([
    echo('Hello {{start}}'),
    { type: 'agent', agentId, text: 'Repeat: {{before}}' },
    { type: 'agent', agentId, text: 'Once more' },
    echo('{{1}} / {{2}}'),
  ]);
  for (let n = 0; n < 2; n++) {
    await run(id, 'Sam');
    await reaches({ state: 'done' });
    expect((await last()).steps.map(({ output }) => output)).toEqual([
      'Hello Sam',
      'You said: Repeat: Hello Sam',
      'You said: Once more\n\nFrom the step before:\nYou said: Repeat: Hello Sam',
      'Hello Sam / You said: Repeat: Hello Sam',
    ]);
  }
});

test('a step that fails ends the run and says why', async () => {
  const id = await make([{ type: 'tool', agentId, tool: 'fail', input: {} }, echo('never')]);
  await run(id);
  await reaches({ steps: [{ state: 'asking' }, { state: 'waiting' }] as never });
  const [waiting] = await netrobot.rules.waiting(person());
  await netrobot.rules.answer(person(), waiting!.approvalId, 'allow');
  await reaches({ state: 'failed' });
  expect((await last()).steps).toMatchObject([
    { state: 'failed', note: expect.stringContaining('not known') },
    { state: 'waiting' },
  ]);
});

test('a question holds the run until it is answered, also after a restart', async () => {
  const id = await make([
    echo('a letter'),
    { type: 'approval', text: 'Is this right?' },
    { type: 'agent', agentId, text: 'sent {{before}}' },
  ]);
  await run(id);
  const question = await vi.waitFor(async () => {
    const [found] = await netrobot.workflows.waiting(person());
    expect(found!.shown).toContain('So far: a letter');
    return found!;
  }, 10_000);
  await netrobot.stop();
  await start();
  await expect(
    netrobot.workflows.answer(person(), question.id, 'something else', true),
  ).rejects.toMatchObject({ code: 'not_allowed' });
  await netrobot.workflows.answer(person(), question.id, question.shown, true);
  await reaches({ state: 'done' });
  expect((await last()).steps[2]!.output).toBe('You said: sent a letter');

  // The added tools are read by the program that starts NetroBot, so they are not here now.
  await make([{ type: 'approval', text: 'Go on?' }], 'Ask');
  await run((await netrobot.workflows.list(person()))[0]!.workflow.id);
  await vi.waitFor(
    async () => expect(await netrobot.workflows.waiting(person())).toHaveLength(1),
    10_000,
  );
  const [no] = await netrobot.workflows.waiting(person());
  await netrobot.workflows.answer(person(), no!.id, no!.shown, false);
  await reaches({ state: 'stopped' });
});

test('a schedule can start one, and says how it ended', async () => {
  const id = await make([echo('hi')]);
  const ruleId = await netrobot.scheduler.save(person(), {
    name: 'Daily',
    on: { type: 'time', cron: '0 9 * * *', timeZone: 'UTC' },
    start: { type: 'workflow', workflowId: id },
    paused: false,
  });
  await netrobot.scheduler.run(person(), ruleId);
  await vi.waitFor(async () => {
    const [schedule] = await netrobot.scheduler.list(person());
    expect(schedule!.last).toMatchObject({ state: 'done', workflowRunId: expect.any(String) });
  }, 10_000);
  expect(await last()).toMatchObject({ from: 'schedule', state: 'done' });
});

test('an agent can start one after a yes, but not from inside one', async () => {
  await make([echo('hi')]);
  const gateways = await netrobot.plugins.use('gateways');
  const beside = netrobot.workflows.beside(gateways);
  const job = await netrobot.jobs.send(person(), { agentId, text: 'go' });
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId, jobId: job.id });
  expect((await beside.toolsFor(scope)).map(({ name }) => name)).toContain('run_workflow');
  const call = { id: 'start-1', tool: 'run_workflow', input: { workflow: 'post' } };
  await expect(beside.call(scope, call)).rejects.toMatchObject({ code: 'needs_approval' });
  const [waiting] = await netrobot.rules.waiting(person());
  expect(waiting!.action.summary).toBe('Start the workflow "Post"');
  await netrobot.rules.answer(person(), waiting!.approvalId, 'allow');
  await expect(beside.call(scope, call)).resolves.toMatchObject({ started: 'Post' });
  await reaches({ from: 'agent', state: 'done' });

  const id = await make([{ type: 'agent', agentId, text: 'work' }], 'Work');
  await run(id);
  const jobId = await vi.waitFor(async () => {
    const views = await netrobot.workflows.list(person());
    const step = views.find(({ workflow }) => workflow.id === id)!.runs[0]!.steps[0]!;
    expect(step.state).toBe('done');
    return step.jobId!;
  }, 10_000);
  const inside = netrobot.scopes.make({ workspaceId: 'home', agentId, jobId });
  expect((await beside.toolsFor(inside)).map(({ name }) => name)).not.toContain('run_workflow');
});

test('what a run got from an account can be deleted with it', async () => {
  const id = await make([echo('from mail'), { type: 'agent', agentId, text: 'Sum up' }]);
  await run(id);
  await reaches({ state: 'done' });
  expect((await netrobot.origins.saved(person(), 'mine')).chats).toHaveLength(1);
  await netrobot.workflows.forget(person(), 'mine');
  expect((await netrobot.workflows.list(person()))[0]!.runs).toEqual([]);
});

test('one that is not finished is kept, and its run stops where something is missing', async () => {
  const empty = await make([], ' ');
  await expect(run(empty)).rejects.toThrow('Add a step');
  await make([], '');
  const id = await make([
    echo('hi'),
    { type: 'tool', agentId, tool: '', input: {} },
    { type: 'approval', text: '' },
  ]);
  expect(await netrobot.workflows.rows(person())).toMatchObject([
    { name: 'Post', isDraft: true },
    { name: 'Untitled workflow' },
    { name: 'Untitled workflow 2' },
  ]);
  await run(id);
  await vi.waitFor(async () => {
    const { runs } = await netrobot.workflows.page(person(), id);
    expect(runs[0]!.state).toBe('failed');
  }, 10_000);
  const { runs } = await netrobot.workflows.page(person(), id);
  expect((await netrobot.workflows.one(person(), runs[0]!.id))!.steps).toMatchObject([
    { state: 'done' },
    { state: 'failed', note: expect.stringContaining('Fill in the tool') },
    { state: 'waiting' },
  ]);
});

test('refuses a name twice, and changes from an agent', async () => {
  await make([echo('hi')]);
  await expect(make([echo('hi')], 'post')).rejects.toMatchObject({ code: 'invalid' });
  const agent = netrobot.scopes.make({ workspaceId: 'home', agentId });
  await expect(netrobot.workflows.list(agent)).rejects.toMatchObject({ code: 'not_allowed' });
});

const words = (text: string, value: string) => ({
  ...{ type: 'if' as const, id: 'split' },
  test: { by: 'words' as const, text, is: 'more' as const, value },
});

test('a run goes one of two ways, and both can come together again', async () => {
  const id = await make([
    { ...words('{{start}}', '100'), yes: 'dear', no: 'cheap' },
    { ...echo('dear: {{before}}'), id: 'dear', next: 'both' },
    { ...echo('cheap: {{before}}'), id: 'cheap', next: 'both' },
    { ...echo('{{before}}, {{2}}'), id: 'both', next: 'end' },
  ]);
  await run(id, 'It costs 1,250.50 dollars');
  await reaches({ state: 'done' });
  const { steps } = await last();
  expect(steps.map(({ state }) => state)).toEqual(['done', 'done', 'skipped', 'done']);
  expect(steps[0]!.yes).toBe(true);
  expect(steps[3]!.output).toBe('dear: It costs 1,250.50 dollars, dear: It costs 1,250.50 dollars');
  await run(id, 'Only 9');
  await reaches({ state: 'done', input: 'Only 9' });
  expect((await last()).steps[3]!.output).toBe('cheap: Only 9, ');
});

test('an AI model can decide the way, and a side can end the run', async () => {
  const test = { by: 'agent' as const, agentId, text: 'It is a bill' };
  const id = await make([
    { type: 'if', id: 'split', test, yes: 'pay', no: 'end' },
    { ...echo('to pay'), id: 'pay' },
  ]);
  await run(id, 'A letter');
  await reaches({ state: 'failed' });
  expect((await last()).steps[0]!.note).toContain('yes or no');
  const model = vi.spyOn(netrobot.workflows as unknown as { model(): Promise<string> }, 'model');
  model.mockResolvedValue('No, it is not.');
  await run(id, 'A letter');
  await reaches({ state: 'done' });
  expect((await last()).steps).toMatchObject([{ yes: false }, { state: 'skipped' }]);
});

test('steps cannot go round or lead nowhere, and one without a line to it never runs', async () => {
  const [first, second, third] = ['a', 'b', 'c'].map((id) => ({ ...echo(id), id }));
  await expect(make([first!, { ...second!, next: 'a' }])).rejects.toThrow('cannot lead back');
  await expect(make([{ ...first!, next: 'x' }])).rejects.toThrow('not there');
  await run(await make([{ ...first!, next: 'c' }, second!, third!]));
  await reaches({ state: 'done' });
  expect((await last()).steps.map(({ state }) => state)).toEqual(['done', 'skipped', 'done']);
  expect(await netrobot.workflows.rows(person())).toMatchObject([{ isDraft: true }]);
});
