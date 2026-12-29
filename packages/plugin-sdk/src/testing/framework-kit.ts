import {
  type Interfaces,
  type Job,
  type Json,
  PluginFailure,
  type Framework,
  type Scope,
  type Step,
} from '@netrobot/contracts';
import { healthy } from '../index.js';
import { exampleModels } from '../examples/models.js';
import type { FakeCore, FakeCoreOptions } from './fake-core.js';
import { all, assert, Kit, same, within } from './kit.js';

/**
 * Two tools: "look", which is always allowed, and "send", which waits for a person. Like the
 * real core, it remembers each call id, and gives back the first result.
 */
export class FakeTools {
  /** What really happened, in order. */
  readonly did: string[] = [];
  /** The approvals asked for, in order. */
  readonly asked: string[] = [];
  private readonly results = new Map<string, Json>();
  private readonly allowed = new Set<string>();

  readonly gateways: Interfaces['gateways'] = {
    ...healthy,
    list: async () => [],
    save: async (_scope, gateway) => ({ id: 'gateway-1', ...gateway }),
    delete: async () => undefined,
    import: async () => ({ moved: 0, left: [] }),
    async *export() {},
    toolsFor: async () => [
      { name: 'look', description: 'Look something up', input: {}, effect: 'read' },
      { name: 'send', description: 'Send something', input: {}, effect: 'send' },
    ],
    call: async (_scope, { id, tool, input }) => {
      const before = this.results.get(id);
      if (before !== undefined) return before;
      if (tool === 'send' && !this.allowed.has(id)) {
        const approvalId = `approval:${id}`;
        if (!this.asked.includes(approvalId)) this.asked.push(approvalId);
        throw new PluginFailure('needs_approval', 'Sending needs a yes.', { approvalId });
      }
      this.did.push(`${tool} ${JSON.stringify(input)}`);
      this.results.set(id, { ok: true });
      return { ok: true };
    },
  };

  /** What the core does when a person says yes. */
  allow(approvalId: string) {
    this.allowed.add(approvalId.slice('approval:'.length));
  }
}

const agents = {
  get: async (_scope: unknown, id: string) => ({
    id,
    name: 'Helper',
    role: 'Assistant',
    instructions: 'Help.',
    model: { pluginId: 'example', model: 'echo' },
    gatewayIds: ['gateway-1'],
    skillIds: [],
  }),
} as unknown as Interfaces['agents'];

const memory = {
  ...healthy,
  recall: async () => [],
  list: async () => ({ items: [] }),
  save: async () => {
    throw new PluginFailure('unavailable', 'Not in this test.');
  },
} as unknown as Interfaces['memory'];

export function frameworkCore(tools = new FakeTools()): FakeCoreOptions {
  return { plugins: { agents, memory, models: exampleModels(), gateways: tools.gateways } };
}

interface Asked {
  scope: Scope;
  job: Job;
}

export function frameworkKit(kit: Kit<'framework'>) {
  const scenario = (
    name: string,
    run: (test: {
      core: FakeCore;
      framework: Framework;
      tools: FakeTools;
      restart: () => Promise<Framework>;
      ask: (text: string, chatId?: string) => Promise<Asked>;
    }) => Promise<void>,
  ) => {
    kit.check(name, () => {
      const tools = new FakeTools();
      const own = new Kit('framework', kit.make, () => frameworkCore(tools));
      return own.start(async ({ core, plugin, restart }) => {
        let jobs = 0;
        const ask = async (text: string, chatId = 'chat-1') => {
          const jobId = `job-${++jobs}`;
          const scope = core.scope({ userId: 'owner', agentId: 'agent-1', jobId });
          const { id: messageId } = await core.chats.add(
            scope,
            { chatId, from: 'user', text },
            `asked:${jobId}`,
          );
          const from = { type: 'person', id: 'owner' } as const;
          const job = { id: jobId, agentId: 'agent-1', chatId, messageId, from };
          await plugin.start(scope, job);
          return { job, scope };
        };
        await run({ core, framework: plugin, tools, restart, ask });
      });
    });
  };

  scenario('answers, live and in the chat', async ({ core, framework, ask }) => {
    const { job, scope } = await ask('Good morning');
    const live = await settled(framework, { job, scope }, 'done');
    const said = live.map((step) => (step.type === 'text' ? step.text : '')).join('');
    if (said) assert('You said: Good morning'.endsWith(said), `Live text was "${said}"`);
    same(await replies(core, 'chat-1'), ['You said: Good morning'], 'The reply in the chat');
  });
  scenario('answers one chat in order', async ({ core, framework, ask }) => {
    const asked = [await ask('one'), await ask('two'), await ask('three')];
    for (const job of asked) await settled(framework, job, 'done');
    same(
      await replies(core, 'chat-1'),
      ['You said: one', 'You said: two', 'You said: three'],
      'The replies',
    );
  });
  scenario('waits for approval, through a restart', async (test) => {
    const { core, tools, ask } = test;
    const job = await ask('use look, send, send');
    await settled(test.framework, job, 'waiting');
    same(tools.did.length, 1, 'Only "look" may run before an answer');

    let framework = await test.restart();
    same(await framework.status(job.scope, job.job.id), 'waiting', 'Status after a restart');
    const unfinished = await framework.unfinished(job.scope);
    same(unfinished, [{ job: job.job, status: 'waiting' }], 'unfinished()');

    const [first, second] = tools.asked;
    tools.allow(second!);
    await framework.continue(job.scope, job.job.id, [{ approvalId: second!, answer: 'allow' }]);
    await settled(framework, job, 'waiting');
    same(tools.did.length, 2, 'Only the allowed "send" may run');

    framework = await test.restart();
    tools.allow(first!);
    await framework.continue(job.scope, job.job.id, [{ approvalId: first!, answer: 'allow' }]);
    await settled(framework, job, 'done');
    same(tools.did.length, 3, 'Each tool must run exactly once');
    same((await replies(core, 'chat-1')).length, 1, 'Replies');
    same(await framework.unfinished(job.scope), [], 'unfinished() at the end');
  });
  scenario('carries on without an action that was denied', async (test) => {
    const { core, framework, tools, ask } = test;
    const job = await ask('use send');
    await settled(framework, job, 'waiting');
    const [approvalId] = tools.asked;
    await framework.continue(job.scope, job.job.id, [{ approvalId: approvalId!, answer: 'deny' }]);
    await settled(framework, job, 'done');
    same(tools.did, [], 'What happened');
    same((await replies(core, 'chat-1')).length, 1, 'Replies');
  });
  scenario('does nothing when a finished job is started again', async (test) => {
    const { core, framework, tools, ask } = test;
    const job = await ask('use look');
    await settled(framework, job, 'done');
    await framework.start(job.scope, job.job);
    await settled(await test.restart(), job, 'done');
    same(tools.did.length, 1, 'Tool calls');
    same((await replies(core, 'chat-1')).length, 1, 'Replies');
  });
  scenario('stops, and does nothing more', async ({ core, framework, tools, ask }) => {
    const job = await ask('slowly use look');
    await framework.stop(job.scope, job.job.id);
    await settled(framework, job, 'stopped');
    await new Promise((resolve) => setTimeout(resolve, 100));
    same(tools.did, [], 'What happened after stop()');
    same(await replies(core, 'chat-1'), [], 'Replies after stop()');
  });
  scenario('holds a paused job, and finishes it later', async (test) => {
    const { core, framework, tools, ask } = test;
    const job = await ask('slowly use look');
    await framework.pause(job.scope, job.job.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    same(await framework.status(job.scope, job.job.id), 'paused', 'Status');
    same(tools.did, [], 'What happened while paused');
    await framework.resume(job.scope, job.job.id);
    await settled(framework, job, 'done');
    same([tools.did.length, (await replies(core, 'chat-1')).length], [1, 1], 'Tools and replies');
  });
  scenario('takes in a message sent while it works', async ({ core, framework, ask }) => {
    const job = await ask('slowly count to ten');
    const text = 'Stop at five';
    const message = { chatId: 'chat-1', from: 'user', text } as const;
    const { id } = await core.chats.add(job.scope, message, 'redirect');
    await framework.redirect(job.scope, job.job.id, id);
    await settled(framework, job, 'done');
    same(await replies(core, 'chat-1'), ['You said: Stop at five'], 'Replies');
  });
  scenario('says when a job fails', async ({ core, framework, ask }) => {
    const job = await ask('break');
    await settled(framework, job, 'failed');
    same(await replies(core, 'chat-1'), [], 'Replies');
  });
}

async function settled(
  framework: Framework,
  { job, scope }: Asked,
  expected: 'done' | 'waiting' | 'stopped' | 'failed',
): Promise<Step[]> {
  const steps = await within(5000, all(framework.watch(scope, job.id)));
  same(await framework.status(scope, job.id), expected, 'Status');
  return steps;
}

async function replies(core: FakeCore, chatId: string) {
  const { items } = await core.chats.messages(core.scope(), chatId);
  return items.filter(({ from }) => from === 'agent').map(({ text }) => text);
}
