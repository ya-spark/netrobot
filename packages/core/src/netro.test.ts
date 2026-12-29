import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  readPackages,
} from '@netrobot/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;

/** Stands in for a local model that answers every time with the same words. */
async function model(url: string | URL | Request) {
  const at = String(url instanceof Request ? url.url : url);
  if (at.endsWith('/api/tags')) {
    return Response.json({ models: [{ name: 'small', model: 'small', size: 1, details: {} }] });
  }
  if (at.endsWith('/api/show')) {
    return Response.json({ capabilities: ['completion', 'tools'], model_info: {} });
  }
  const at0 = '2027-01-01T00:00:00Z';
  const message = { role: 'assistant', content: 'Three emails need you.' };
  const line = { model: 'small', created_at: at0, message, done: true, done_reason: 'stop' };
  return new Response(`${JSON.stringify({ ...line, prompt_eval_count: 1, eval_count: 1 })}\n`);
}

beforeEach(async () => {
  vi.stubGlobal('fetch', model);
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter((item): item is PluginPackage => 'manifest' in item),
  });
  await netrobot.firstAgent(person());
  await netrobot.finishSetup(person(), 'ollama');
});
afterEach(async () => {
  await netrobot.stop();
  vi.unstubAllGlobals();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const agents = async () => (await netrobot.plugins.use('agents')).list(person());
const netro = async () => (await agents()).find(({ name }) => name === 'Netro Assistant')!;
let calls = 0;
/** As Netro would, in a job of its own. */
async function use(tool: string, input: object = {}) {
  const { id } = await netro();
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: id, jobId: 'job' });
  const gateways = await netrobot.plugins.use('gateways');
  return gateways.call(scope, { id: `job/${++calls}`, tool, input: input as never });
}
const click = async (yes = true) => {
  const [change] = await netrobot.changes.waiting(person());
  await netrobot.changes.answer(person(), change!.id, change!.shown, yes);
  return change!;
};

test('setup makes Netro, who says hello', async () => {
  const { id } = await netro();
  const [chat] = (await netrobot.chats.list(person(), id)).items;
  const { items } = await netrobot.chats.messages(person(), chat!.id);
  expect(items[0]!.text).toContain('Hello, I am Netro Assistant');
  expect(await netrobot.intro.step(person(), chat!.id)).toMatchObject({ step: 0, of: 5 });
});

test('an agent is created only by a click on what was shown', async () => {
  const asked = await use('create_agent', {
    name: 'Jobs',
    instructions: 'Find job openings.',
    skills: 'none',
  });
  expect(asked).toHaveProperty('waiting');
  expect(await agents()).toHaveLength(1);
  const [change] = await netrobot.changes.waiting(person());
  expect(change!.shown).toContain('Find job openings.');
  await expect(
    netrobot.changes.answer(person(), change!.id, 'Create the agent "Other".', true),
  ).rejects.toThrow('not what was on the screen');
  const agent = netrobot.scopes.make({ workspaceId: 'home', agentId: (await netro()).id });
  await expect(netrobot.changes.answer(agent, change!.id, change!.shown, true)).rejects.toThrow(
    'Only you',
  );
  await click();
  expect((await agents()).map(({ name }) => name)).toContain('Jobs');
  expect((await netrobot.activity.list({ workspaceId: 'home' }, {})).items[0]).toMatchObject({
    action: 'netrobot.agent.save',
    decidedBy: { userId: 'owner' },
  });
});

test('a change is shown in parts, in the chat it was asked for in', async () => {
  const { id } = await netro();
  const { chatId, id: jobId } = await netrobot.jobs.send(person(), { agentId: id, text: 'Hi' });
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: id, jobId });
  const rule = { name: 'News', paused: false } as const;
  await netrobot.changes.ask(scope, {
    type: 'schedule.save',
    rule: {
      ...rule,
      on: { type: 'time', cron: '30 8 * * 1-5', timeZone: 'Europe/London' },
      start: { type: 'agent', agentId: id, text: 'Give me the news.' },
    },
  });
  const [change] = await netrobot.changes.waiting(person());
  expect(change).toMatchObject({
    chatId,
    title: 'Add the schedule "News"',
    parts: [
      { label: 'When', text: 'Monday to Friday at 08:30 (Europe/London)' },
      { label: 'Who does it', text: 'Netro Assistant' },
      { label: 'What to do', text: 'Give me the news.' },
    ],
  });
  // The click agrees to everything that was laid out.
  for (const { text } of change!.parts) expect(change!.shown).toContain(text);
  await click();
  expect((await netrobot.scheduler.list(person())).map(({ rule }) => rule.name)).toContain('News');
  const newest = async () => (await netrobot.history(person(), {})).items[0]!;
  expect((await newest()).chat).toEqual({ agentId: id, chatId });
  await netrobot.changes.ask(scope, { type: 'everything.pause' });
  expect(await newest()).toMatchObject({ jobId, chat: { chatId } });
  await netrobot.chats.delete(person(), chatId);
  expect(await newest()).not.toHaveProperty('chat');
});

test('a new agent is given the skills that fit, and none is forgotten', async () => {
  const list = await netrobot.plugins.use('agents');
  const skill = { description: 'Bakes to order', text: 'Ask first.', files: [] };
  const made = { ...skill, name: 'Cake baker', madeBy: 'person' } as const;
  const { id } = await list.saveSkill(person(), made);
  const asked = { name: 'Bakery', instructions: 'Bake cakes.' };
  await expect(use('create_agent', asked)).rejects.toThrow('Cake baker (Bakes to order)');
  await use('create_agent', { ...asked, skills: 'cake baker' });
  const [change] = await netrobot.changes.waiting(person());
  expect(change!.parts).toContainEqual({ label: 'Skills', text: 'Cake baker' });
  await click();
  expect((await agents()).find(({ name }) => name === 'Bakery')!.skillIds).toEqual([id]);
});

test('writes and changes a skill, each with a click on the whole text', async () => {
  const skills = async () => (await netrobot.plugins.use('agents')).skills(person());
  const before = (await skills()).length;
  await use('create_skill', {
    name: 'Invoices',
    description: 'Writes invoices',
    instructions: 'Ask for the amount.\u200b',
  });
  expect(await skills()).toHaveLength(before);
  const [change] = await netrobot.changes.waiting(person());
  expect(change!.parts).toContainEqual({ label: 'Who uses it', text: 'Netro Assistant' });
  // What cannot be seen is made visible.
  expect(change!.shown).toContain('Ask for the amount.[U+200B]');
  await click();
  const made = (await skills()).find(({ name }) => name === 'Invoices')!;
  expect(made.madeBy).toBe('agent');
  expect((await netro()).skillIds).toContain(made.id);

  await use('change_skill', { skill: 'invoices', instructions: 'Ask for the date too.' });
  await click();
  expect(await use('read_skill', { skill: 'invoices' })).toMatchObject({
    description: 'Writes invoices',
    instructions: 'Ask for the date too.',
  });
  await use('delete_skill', { skill: 'invoices' });
  await click();
  expect(await skills()).toHaveLength(before);
  expect((await netro()).skillIds).not.toContain(made.id);
});

test('changes a setting of a plugin with a click, and never a key', async () => {
  const set = (plugin: string, setting: string, value: string) =>
    use('change_plugin_setting', { plugin, setting, value });
  await expect(set('ollama', 'thinking', 'true')).rejects.toThrow('think (Let models think');
  await expect(set('ollama', 'contextTokens', '5')).rejects.toThrow('at least 2048');
  await expect(set('claude', 'apiKey', 'x')).rejects.toThrow('typed by the user');
  expect(await set('ollama', 'think', 'true')).toHaveProperty('waiting');
  const values = async () =>
    (await netrobot.pluginForms(person())).find(({ id }) => id === 'ollama')!.settings!.values;
  expect(await values()).toMatchObject({ think: false });
  expect((await netrobot.changes.waiting(person()))[0]!.shown).toContain('true (now false)');
  await click();
  expect(await values()).toMatchObject({ think: true, contextTokens: 32768 });
});

test('every tool of the main assistant says what it does, so that none asks twice', async () => {
  const tools = await netrobot.plugins.use('tools', 'netrobot-manage');
  for (const { name } of await tools.list()) {
    expect(await netrobot.connections.effect('netrobot-manage', name), name).toBe('read');
  }
});

test('holding back happens at once, and allowing more again takes a click', async () => {
  expect(await use('limit_agents', { agent: 'every', action: 'send', answer: 'deny' })).toEqual({
    done: true,
  });
  const [rule] = await netrobot.rules.list(person());
  expect(rule!.answer).toBe('deny');
  expect(await use('delete_rule', { rule: rule!.id })).toHaveProperty('waiting');
  expect(await netrobot.rules.list(person())).toHaveLength(1);
  await click(false);
  expect(await netrobot.rules.list(person())).toHaveLength(1);

  expect(await use('stop_everything')).toEqual({ done: true });
  await vi.waitFor(() => expect(netrobot.isPaused(person())).toBe(true), 10_000);
  expect(netrobot.isPaused(person())).toBe(true);
});

test('adding and deleting plugins waits for a click', async () => {
  expect(await use('delete_plugin', { plugin: 'telegram' })).toHaveProperty('waiting');
  await click();
  expect(netrobot.status().map(({ id }) => id)).not.toContain('telegram');
  expect(await use('add_plugin', { from: 'telegram' })).toHaveProperty('waiting');
  expect(netrobot.status().map(({ id }) => id)).not.toContain('telegram');
  await click();
  expect(netrobot.status().map(({ id }) => id)).toContain('telegram');
});

test('passes a task to another agent and brings back the answer', async () => {
  await use('create_agent', { name: 'Inbox', instructions: 'Sort email.', skills: 'none' });
  await click();
  const answer = await use('ask_agent', { agent: 'inbox', task: 'What needs me?' });
  expect(answer).toEqual({ status: 'done', reply: 'Three emails need you.' });
  expect(await use('recent_activity')).toBeInstanceOf(Array);
});

test('no other agent can change NetroBot, and Netro can be made again', async () => {
  const { id, gatewayIds } = await netro();
  const list = await netrobot.plugins.use('agents');
  const other = await list.create(person(), {
    name: 'Other',
    role: '',
    instructions: '',
    gatewayIds,
    skillIds: [],
  });
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: other.id, jobId: 'x' });
  const gateways = await netrobot.plugins.use('gateways');
  await expect(
    gateways.call(scope, { id: 'x/1', tool: 'stop_everything', input: {} }),
  ).rejects.toThrow('Only the main assistant');
  await list.delete(person(), id);
  await netrobot.main.make(person());
  expect((await netro()).id).not.toBe(id);
});
