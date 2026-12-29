import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  originals,
  readPackages,
} from '@netrobot/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
const updates: object[] = [];
const sent: { chat_id: string; text: string; reply_markup?: unknown }[] = [];
let number = 0;

/** Stands in for Telegram. */
async function telegram(url: string, init: { body: string }) {
  const body = JSON.parse(init.body) as { offset?: number };
  let result: unknown = true;
  if (url.endsWith('/getUpdates')) {
    await new Promise((done) => setTimeout(done, 20));
    result = updates.filter((u) => (u as { update_id: number }).update_id >= (body.offset ?? 0));
  }
  if (url.endsWith('/sendMessage')) sent.push(body as (typeof sent)[number]);
  return new Response(JSON.stringify({ ok: true, result }));
}

const chat = (id: number) => ({ id, type: 'private' });
const write = (from: number, text: string) =>
  updates.push({
    update_id: ++number,
    message: { date: number, chat: chat(from), from: { id: from, first_name: `P${from}` }, text },
  });
const press = (from: number, data: string) =>
  updates.push({
    update_id: ++number,
    callback_query: { id: 'q', data, from: { id: from }, message: { chat: chat(from) } },
  });
const to = (id: number) => sent.filter((m) => m.chat_id === String(id)).map((m) => m.text);
const heard = (id: number, text: string) =>
  vi.waitFor(() => expect(to(id).join('\n')).toContain(text), { timeout: 10_000 });

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });

beforeEach(async () => {
  updates.length = sent.length = 0;
  vi.stubGlobal('fetch', telegram);
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const packages = async (path: string) => {
    const root = fileURLToPath(new URL(path, import.meta.url));
    const found =
      path === 'originals' ? await originals() : await readPackages(root, { bundled: true });
    return found.filter((item): item is PluginPackage => 'manifest' in item);
  };
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter((i) => i.manifest.type !== 'channels'),
      ...(await packages('originals')).filter((i) => i.manifest.type === 'channels'),
    ],
  });
  await netrobot.saveSettings(person(), 'telegram', { token: 'test-token' });
});
afterEach(async () => {
  await netrobot.stop();
  vi.unstubAllGlobals();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

test('a stranger never reaches an agent, and only the owner answers', async () => {
  write(1, 'Read my email');
  await heard(1, 'do not know you');
  write(2, 'Hello');
  await heard(2, 'do not know you');
  const agents = await (await netrobot.plugins.use('agents')).list(person());
  expect((await netrobot.chats.list(person(), agents[0]?.id ?? 'a')).items).toEqual([]);

  await netrobot.channels.setSender(person(), 'telegram', '1', 'owner');
  await netrobot.channels.setSender(person(), 'telegram', '2', 'allowed');
  await heard(1, 'You are in');

  const run = vi.fn(async () => null);
  const action = {
    name: 'mail.send',
    effect: 'send' as const,
    summary: 'Send an email',
    details: { body: 'x'.repeat(9000) },
    targets: {},
  };
  const agent = netrobot.scopes.make({ workspaceId: 'home', agentId: 'a', jobId: 'j' });
  await netrobot.gate.act('test', agent, 'call-1', action, run).catch(() => undefined);
  await heard(1, 'Send an email');
  await vi.waitFor(() => expect(sent.some((m) => m.reply_markup)).toBe(true), 10_000);
  // The whole draft is there, in as many messages as it takes.
  expect(to(1).join('').split('x').length - 1).toBeGreaterThanOrEqual(9000);
  expect(to(2).join('')).not.toContain('Send an email');

  const [waiting] = await netrobot.rules.waiting(person());
  press(2, `a:${waiting!.approvalId}`);
  await heard(2, 'Only the owner');
  expect(await netrobot.rules.waiting(person())).toHaveLength(1);
  press(1, `a:${waiting!.approvalId}`);
  await heard(1, 'Allowed.');
  expect(await netrobot.rules.waiting(person())).toHaveLength(0);
});
