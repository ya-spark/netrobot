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
import type { NetroRuntime } from '@netro-runtime/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
type Said = { to: string; thread?: string | undefined; text: string; buttons?: boolean };
let sent: Said[];
/** What the plugins wrote on their connection. */
let wrote: Record<string, unknown>[];
let sockets: Socket[];

/** Stands in for the connection to Slack or Discord. */
class Socket extends EventTarget {
  static readonly OPEN = 1;
  readyState = 1;
  constructor(readonly url: string) {
    super();
    sockets.push(this);
    setTimeout(() => {
      this.dispatchEvent(new Event('open'));
      if (url.includes('discord')) this.say({ op: 10, d: { heartbeat_interval: 100 } });
    });
  }
  say(message: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
  send(text: string) {
    const message = JSON.parse(text) as { op?: number };
    wrote.push(message);
    if (message.op === 1) this.say({ op: 11 });
    if (message.op === 2) {
      const d = {
        session_id: 's1',
        resume_gateway_url: 'wss://resume.discord.gg',
        user: { id: 'bot' },
      };
      this.say({ op: 0, t: 'READY', s: 1, d });
    }
  }
  end(code: number) {
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
  close(code = 1000) {
    this.end(code);
  }
}

async function web(url: string, init: { body?: string | URLSearchParams }) {
  const answer = (value: object) => new Response(JSON.stringify(value));
  if (url.startsWith('https://slack.com/api/')) {
    const body = Object.fromEntries(new URLSearchParams(init.body as URLSearchParams));
    if (url.endsWith('chat.postMessage')) {
      sent.push({
        to: body['channel']!,
        thread: body['thread_ts'],
        text: body['markdown_text'] ?? body['text']!,
        buttons: 'blocks' in body,
      });
    }
    return answer({
      ok: true,
      url: 'wss://slack.example/',
      user: { real_name: `Name of ${body['user']}` },
      channel: { name: 'team' },
    });
  }
  const path = url.replace('https://discord.com/api/v10', '');
  if (path === '/channels/thread-1') return answer({ type: 11, name: 'A', parent_id: 'chan' });
  if (path === '/channels/chan') return answer({ type: 0, name: 'help' });
  if (path === '/guilds/server') return answer({ name: 'Friends' });
  const [, to] = /^\/channels\/(.+)\/messages$/.exec(path) ?? [];
  if (to) {
    const body = JSON.parse(init.body as string) as { content: string; components?: object };
    sent.push({ to, text: body.content, buttons: 'components' in body });
  }
  return answer({ id: '1' });
}

const to = (place: string) =>
  sent.filter((one) => `${one.to}${one.thread ? `:${one.thread}` : ''}` === place);
const heard = (place: string, text: string) =>
  vi.waitFor(
    () =>
      expect(
        to(place)
          .map((one) => one.text)
          .join('\n'),
      ).toContain(text),
    { timeout: 10_000 },
  );
const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const open = () => vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0), 10_000);

let number = 0;
/** Someone writes in Slack. Without a thread, right in the channel or the direct chat. */
function slack(user: string, channel: string, text: string, thread?: string) {
  const ts = `${1_800_000_000 + ++number}.0001`;
  const direct = channel.startsWith('D');
  const event = {
    ...(direct ? { type: 'message', channel_type: 'im' } : { type: 'app_mention' }),
    ...{ user, channel, ts, text: direct ? text : `<@UBOT> ${text}` },
    ...(thread && { thread_ts: thread }),
  };
  const envelope = {
    type: 'events_api',
    envelope_id: `env-${number}`,
    payload: { event_id: `event-${number}`, event, authorizations: [{ user_id: 'UBOT' }] },
  };
  sockets.at(-1)!.say(envelope);
  return { ts, envelope };
}

let seq = 1;
function discord(user: string, channel: string, text: string, more: object = {}) {
  sockets.at(-1)!.say({
    op: 0,
    t: 'MESSAGE_CREATE',
    s: ++seq,
    d: {
      id: `m${seq}`,
      channel_id: channel,
      author: { id: user, username: user },
      content: text,
      timestamp: new Date(1_800_000_000_000 + seq * 1000).toISOString(),
      ...more,
    },
  });
}
const mention = { guild_id: 'server', mentions: [{ id: 'bot' }] };

beforeEach(async () => {
  [sent, wrote, sockets, seq] = [[], [], [], 1];
  vi.stubGlobal('fetch', web);
  vi.stubGlobal('WebSocket', Socket);
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../test-plugins/good/', import.meta.url));
  const good = await readPackages(root, { bundled: true });
  const packages = [
    ...good.filter((item) => 'manifest' in item && item.manifest.type !== 'channels'),
    ...(await originals()).filter((i) => 'manifest' in i && i.manifest.type === 'channels'),
  ] as PluginPackage[];
  netrobot = await NetroBot.start({ folder, packages });
  await (
    await netrobot.plugins.use('agents')
  ).create(person(), {
    name: 'Worker',
    role: '',
    instructions: 'Help.',
    model: { pluginId: 'example-models', model: 'echo' },
    gatewayIds: [],
    skillIds: [],
  });
});
afterEach(async () => {
  await netrobot.stop();
  vi.unstubAllGlobals();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const useSlack = async () => {
  await netrobot.saveSettings(person(), 'slack', { botToken: 'xoxb-1', appToken: 'xapp-1' });
  await open();
};
const useDiscord = async () => {
  await netrobot.saveSettings(person(), 'discord', { token: 'secret' });
  await open();
};
/** The jobs, oldest first, with whether each is held to what may be shared. */
async function jobs() {
  const rows = await (netrobot as unknown as { runtime: NetroRuntime }).runtime.db
    .selectFrom('jobs')
    .select(['id', 'agentId', 'chatId', 'fromId'])
    .where('fromType', '=', 'channel')
    .execute();
  return Promise.all(
    rows.map(async ({ id, agentId, chatId, fromId }) => {
      const scope = netrobot.scopes.make({ workspaceId: 'home', agentId, jobId: id });
      const memories = await netrobot.channels.memories(scope);
      return { chatId, fromId, scope, memories };
    }),
  );
}

test('Slack: an agent answers in the thread it was asked in, without private memory', async () => {
  await netrobot.profile.save(person(), { about: 'Lives at a secret address' }, 'UTC');
  await useSlack();
  const first = slack('U1', 'C1', 'Hello there');
  await heard(`C1:${first.ts}`, 'do not answer here yet');
  expect(wrote).toContainEqual({ envelope_id: first.envelope.envelope_id });
  expect(await netrobot.channels.places(person())).toMatchObject([
    { channelId: 'slack', placeId: 'C1', name: '#team', state: 'waiting' },
  ]);
  expect(await jobs()).toEqual([]);

  await netrobot.channels.setPlace(person(), 'slack', 'C1', { state: 'allowed' });
  const asked = slack('U1', 'C1', 'What &lt;b&gt; is');
  await heard(`C1:${asked.ts}`, 'Name of U1: What <b> is');
  // Slack sends it again if it did not hear back in time.
  sockets.at(-1)!.say(asked.envelope);
  slack('U2', 'C1', 'And then', asked.ts);
  await heard(`C1:${asked.ts}`, 'Name of U2: And then');
  const other = slack('U2', 'C1', 'Something else');
  await heard(`C1:${other.ts}`, 'Something else');

  const all = await jobs();
  expect(all).toHaveLength(3);
  expect(all[1]!.chatId).toBe(all[0]!.chatId);
  expect(all[2]!.chatId).not.toBe(all[0]!.chatId);
  for (const { memories, scope } of all) {
    expect(memories).toEqual(['shared']);
    expect(await netrobot.profile.tell(scope)).not.toContain('secret address');
  }

  // Also when the owner goes on in that chat, in NetroBot itself.
  const { chatId } = all[0]!;
  const { agentId } = all[0]!.scope;
  const own = await netrobot.jobs.send(person(), { agentId: agentId!, chatId, text: 'More' });
  const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: agentId!, jobId: own.id });
  expect(await netrobot.channels.memories(scope)).toEqual(['shared']);

  await netrobot.channels.setPlace(person(), 'slack', 'C1', { state: 'blocked' });
  slack('U1', 'C1', 'Still there?', asked.ts);
  await new Promise((done) => setTimeout(done, 200));
  expect(await jobs()).toHaveLength(3);
});

test('Slack: only the owner answers approvals, and only in their own chat', async () => {
  await useSlack();
  slack('U1', 'D1', 'Hi');
  await heard('D1', 'do not know you');
  await netrobot.channels.setSender(person(), 'slack', 'U1', 'owner');
  await heard('D1', 'You are in');
  // In a thread of the direct chat, the answer goes there too.
  const top = slack('U1', 'D1', 'In a thread', '1.2');
  await heard('D1:1.2', 'In a thread');
  expect(top.envelope.type).toBe('events_api');
  expect((await jobs())[0]!.memories).toBeUndefined();
  slack('U1', 'D1', '!agents');
  await heard('D1', '(now)');

  slack('U2', 'C1', 'Hi');
  await vi.waitFor(async () => expect(await netrobot.channels.places(person())).toHaveLength(1));
  await netrobot.channels.setPlace(person(), 'slack', 'C1', { state: 'allowed' });
  const { ts } = slack('U2', 'C1', 'Send it');
  await heard(`C1:${ts}`, 'Send it');
  const { scope } = (await jobs()).at(-1)!;
  const action = {
    name: 'mail.send',
    effect: 'send' as const,
    summary: 'Send an email',
    details: { body: 'See <https://bad.example|your bank>' },
    targets: {},
  };
  const run = vi.fn(async () => null);
  await netrobot.gate.act('test', scope, 'call-1', action, run).catch(() => undefined);
  await heard('D1', 'Allow this?');
  // Codes are shown as they are.
  await heard('D1', '&lt;https://bad.example|your bank&gt;');
  await heard(`C1:${ts}`, 'The owner has to allow this first.');
  expect(
    to(`C1:${ts}`)
      .map((one) => one.text)
      .join(),
  ).not.toContain('your bank');

  const [waiting] = await netrobot.rules.waiting(person());
  const press = (user: string, channel: string) =>
    sockets.at(-1)!.say({
      type: 'interactive',
      envelope_id: `press-${user}-${channel}`,
      payload: {
        type: 'block_actions',
        user: { id: user },
        channel: { id: channel },
        actions: [{ value: `a:${waiting!.approvalId}` }],
      },
    });
  press('U1', 'C1');
  press('U2', 'D2');
  await new Promise((done) => setTimeout(done, 200));
  expect(await netrobot.rules.waiting(person())).toHaveLength(1);
  press('U1', 'D1');
  await heard('D1', 'Allowed.');
  expect(await netrobot.rules.waiting(person())).toHaveLength(0);
});

test('a shared chat cannot look at NetroBot itself, and a passed on task stays shared', async () => {
  await useSlack();
  slack('U1', 'C1', 'Hi');
  await vi.waitFor(async () => expect(await netrobot.channels.places(person())).toHaveLength(1));
  await netrobot.channels.setPlace(person(), 'slack', 'C1', { state: 'allowed' });
  const { ts } = slack('U1', 'C1', 'Look');
  await heard(`C1:${ts}`, 'Look');
  const { scope } = (await jobs())[0]!;
  const look = (name: string) =>
    netrobot.gate.act(
      'test',
      scope,
      `call-${name}`,
      { name, effect: 'read', summary: 'Look', details: {}, targets: {} },
      async () => 'seen',
    );
  await expect(look('netrobot-manage.recent_activity')).rejects.toThrow('Others can read');
  await expect(look('netrobot-manage.ask_agent')).resolves.toBe('seen');

  const chatId = await netrobot.channels.chatFor(scope, scope.agentId!, 'Do it');
  const { id } = await netrobot.jobs.send(person(), {
    agentId: scope.agentId!,
    chatId: chatId!,
    text: 'Do it',
    from: { type: 'agent', id: scope.agentId! },
  });
  const passed = netrobot.scopes.make({ workspaceId: 'home', agentId: scope.agentId!, jobId: id });
  expect(await netrobot.channels.memories(passed)).toEqual(['shared']);
  await vi.waitFor(async () => expect(await netrobot.jobs.status(person(), id)).toBe('done'));
  // The agent of a place is one that exists, and only the person chooses it.
  await expect(
    netrobot.channels.setPlace(person(), 'slack', 'C1', { agentId: 'nobody' }),
  ).rejects.toThrow('does not exist');
  await expect(
    netrobot.channels.setPlace(scope, 'slack', 'C1', { state: 'allowed' }),
  ).rejects.toThrow('Only you');
});

test('Discord: an agent answers only in channels the owner allows, and in their threads', async () => {
  await useDiscord();
  await vi.waitFor(() => expect(wrote).toContainEqual(expect.objectContaining({ op: 2 })));
  // Not meant for the agent.
  discord('ann', 'chan', 'Hello all', { guild_id: 'server', mentions: [] });
  discord('ann', 'chan', '<@bot> Hello', mention);
  await heard('chan', 'do not answer here yet');
  const places = await netrobot.channels.places(person());
  expect(places).toMatchObject([{ placeId: 'chan', name: '#help in Friends' }]);
  await netrobot.channels.setPlace(person(), 'discord', 'chan', { state: 'allowed' });
  discord('ann', 'chan', '<@bot> What now', mention);
  await heard('chan', 'ann: What now');
  discord('ben', 'thread-1', 'In here <@bot>', mention);
  await heard('thread-1', 'ben: In here');
  const all = await jobs();
  expect(all).toHaveLength(2);
  expect(all[0]!.chatId).not.toBe(all[1]!.chatId);
  expect(all.map(({ memories }) => memories)).toEqual([['shared'], ['shared']]);
  // It stays connected.
  await vi.waitFor(() =>
    expect(wrote.filter(({ op }) => op === 1).length).toBeGreaterThanOrEqual(2),
  );

  // A lost connection goes on where it was.
  const { length } = sockets;
  sockets.at(-1)!.end(1006);
  await vi.waitFor(() => expect(sockets.length).toBe(length + 1), 10_000);
  expect(sockets.at(-1)!.url).toContain('wss://resume.discord.gg/');
  await vi.waitFor(() => expect(wrote).toContainEqual(expect.objectContaining({ op: 6 })));
  expect(wrote.find(({ op }) => op === 6)).toMatchObject({ d: { session_id: 's1', seq } });
  discord('ann', 'dm', 'Hi');
  await heard('dm', 'do not know you');
});
