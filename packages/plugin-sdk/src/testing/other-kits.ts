import type { Json, ModelInfo, ModelPart } from '@netrobot/contracts';
import { all, assert, fails, type Kit, same, stream, within } from './kit.js';

export function accountsKit(kit: Kit<'accounts'>, signIn: { good: Json; bad: Json }) {
  kit.with('lets the owner in, and nobody else', async ({ core, plugin }) => {
    same(typeof (await plugin.signInForm(core.scope())), 'object', 'signInForm()');
    const bad = await plugin.signIn(core.scope(), signIn.bad);
    assert('refused' in bad && bad.refused !== '', 'Wrong details must be refused with a reason');
    const good = await plugin.signIn(core.scope(), signIn.good);
    assert('user' in good, 'The right details were refused');
    const { user } = good;
    same(await plugin.user(user.id), user, 'user()');
    same(await plugin.user('nobody'), undefined, 'user() for nobody');
    const [workspace] = await plugin.workspaces(user.id);
    assert(workspace !== undefined, 'The user has no workspace');
    same(await plugin.workspaces('nobody'), [], 'workspaces() for nobody');

    const target = { type: 'agent', id: 'agent-1' };
    const own = core.scope({ workspaceId: workspace.id, userId: user.id });
    same(await plugin.can(own, 'manage', target), true, 'can() for the owner');
    const stranger = core.scope({ workspaceId: workspace.id, userId: 'nobody' });
    same(await plugin.can(stranger, 'use', target), false, 'can() for a stranger');
  });
  kit.with('slows down repeated wrong passwords', async ({ core, plugin }) => {
    for (let i = 0; i < 20; i++) {
      const result = await plugin.signIn(core.scope(), signIn.bad);
      if ('retryAfter' in result && result.retryAfter! > 0) return;
    }
    throw new Error('20 wrong sign-ins in a row were not slowed down');
  });
  kit.with('moves the same sign-in to another copy', async (from) => {
    const items = await all(from.plugin.export(from.core.scope()));
    await kit.start(async (to) => {
      const { left } = await to.plugin.import(to.core.scope(), stream(items));
      same(left, [], 'What could not move');
      assert(
        'user' in (await to.plugin.signIn(to.core.scope(), signIn.good)),
        'The owner cannot sign in',
      );
    });
  });
}

export function modelsKit(kit: Kit<'models'>) {
  const ask = (model: string) => ({
    model,
    messages: [{ role: 'user' as const, text: 'Say hello' }],
    tools: [],
  });
  const first = async (list: Promise<ModelInfo[]>) => {
    const [model] = await list;
    assert(model !== undefined, 'list() is empty');
    return model.id;
  };
  kit.with('answers, and says how many tokens it used', async ({ core, plugin }) => {
    const parts: ModelPart[] = await all(
      plugin.run(core.scope(), ask(await first(plugin.list(core.scope())))),
    );
    const last = parts.at(-1);
    assert(last?.type === 'end', 'The last part must be "end"');
    same(parts.filter(({ type }) => type === 'end').length, 1, 'Number of "end" parts');
    assert(last.inputTokens > 0 && last.outputTokens > 0, 'It must count tokens');
    assert(
      parts.some((part) => part.type === 'text' && part.text !== ''),
      'It gave no text',
    );
  });
  kit.with('ends when the reader stops early', async ({ core, plugin }) => {
    const model = await first(plugin.list(core.scope()));
    await within(
      2000,
      (async () => {
        for await (const _ of plugin.run(core.scope(), ask(model))) break;
      })(),
    );
  });
  kit.with('refuses a model it does not have', async ({ core, plugin }) => {
    const error = await fails(all(plugin.run(core.scope(), ask('no-such-model'))), 'run()');
    same(error.code, 'not_found', 'The error code');
  });
}

export function toolsKit(kit: Kit<'tools'>, example: { tool: string; input: Json; result: Json }) {
  kit.with('lists its tools, and runs one', async ({ core, plugin }) => {
    const tools = await plugin.list();
    const found = tools.find(({ name }) => name === example.tool);
    assert(found !== undefined, `There is no tool called "${example.tool}"`);
    assert(found.description !== '', 'A tool needs a description');
    same(typeof found.input, 'object', 'The input must be a JSON Schema');
    const call = { id: 'call-1', tool: example.tool, input: example.input };
    same(await plugin.call(core.scope(), call), example.result, 'The result');
  });
  kit.with('refuses a tool it does not have', async ({ core, plugin }) => {
    const call = { id: 'call-1', tool: 'no-such-tool', input: {} };
    const error = await fails(plugin.call(core.scope(), call), 'call()');
    same(error.code, 'not_found', 'The error code');
  });
}

/** A test copy of the service behind a channel, such as a chat app. */
export interface ChannelPeer {
  /** Someone writes to the product. */
  write(text: string): void;
  /** What the product sent, in order. */
  sent(): string[];
}

export function channelsKit(kit: Kit<'channels'>, peer: () => ChannelPeer) {
  kit.with('passes on a message, and answers in the same chat', async ({ core, plugin }) => {
    const other = peer();
    other.write('Hello');
    const incoming = plugin.incoming(core.scope())[Symbol.asyncIterator]();
    const { value: message, done } = await within(2000, incoming.next());
    assert(!done, 'incoming() ended without a message');
    same(message.text, 'Hello', 'The message');
    assert(message.senderId !== '' && message.chatId !== '', 'It must say who wrote, and where');
    await plugin.send(core.scope(), message.chatId, { text: 'Hi there' }, 'key-1');
    same(other.sent(), ['Hi there'], 'What was sent');
    await incoming.return?.();
  });
  kit.with('sends once for each key', async ({ core, plugin }) => {
    for (const key of ['key-1', 'key-1', 'key-2']) {
      await plugin.send(core.scope(), 'chat-1', { text: key }, key);
    }
    same(peer().sent(), ['key-1', 'key-2'], 'What was sent');
  });
}
