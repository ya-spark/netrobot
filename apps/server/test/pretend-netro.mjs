// Stands in for the program "netro", which is not part of this repository.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk';

const { PRETEND_PROJECT: root } = process.env;
if (process.argv.at(-1) === '--projects') {
  console.log(JSON.stringify([{ name: 'shop', root }]));
  process.exit(0);
}
if (process.argv.slice(2).join(' ') !== 'code --acp') process.exit(2);

const { agent: calls, client: back } = methods;
let mode = 'ask';
let stopped = () => undefined;
const configOptions = () => [
  {
    ...{ type: 'select', id: 'mode', name: 'Mode', currentValue: mode },
    options: [
      { value: 'ask', name: 'Ask', description: 'It asks first' },
      { value: 'plan', name: 'Plan' },
    ],
  },
];
const options = [
  { optionId: '0', name: 'Allow once', kind: 'allow_once' },
  { optionId: '1', name: 'Deny once', kind: 'reject_once' },
];
let count = 0;
agent({ name: 'pretend' })
  .onRequest(calls.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }))
  .onRequest(calls.session.new, ({ params }) => {
    if (!existsSync(params.cwd)) throw RequestError.internalError('There is no such folder.');
    if (existsSync(join(params.cwd, 'open'))) throw RequestError.internalError('It is open.');
    return { sessionId: `new${++count}`, configOptions: configOptions() };
  })
  .onRequest(calls.session.list, ({ params }) => ({
    sessions: [{ sessionId: 'old', cwd: params.cwd, title: 'Before' }],
  }))
  .onRequest(calls.session.load, async ({ params, client }) => {
    const { sessionId } = params;
    if (sessionId !== 'old') throw RequestError.sessionNotFound(sessionId);
    const tell = (update) => client.notify(back.session.update, { sessionId, update });
    const content = (text) => ({ content: { type: 'text', text } });
    await tell({ sessionUpdate: 'user_message_chunk', ...content('Hello') });
    await tell({ sessionUpdate: 'agent_message_chunk', ...content('Hello to you') });
    return { configOptions: configOptions() };
  })
  .onRequest(calls.session.setConfigOption, ({ params }) => {
    mode = params.value;
    return { configOptions: configOptions() };
  })
  .onNotification(calls.session.cancel, () => stopped())
  .onRequest(calls.session.prompt, async ({ params, client }) => {
    const { sessionId, prompt } = params;
    const [{ text: wanted }] = prompt;
    const tell = (update) => client.notify(back.session.update, { sessionId, update });
    const say = (text) =>
      tell({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    if (wanted === 'break') {
      console.error('It broke.');
      process.exit(1);
    }
    if (wanted === 'wait') {
      await new Promise((done) => (stopped = done));
      return { stopReason: 'cancelled' };
    }
    await say('I will ');
    await say('look.');
    const path = join(root, 'a.txt');
    const step = { toolCallId: 't1', title: 'Changing a.txt', kind: 'edit' };
    await tell({ sessionUpdate: 'tool_call', ...step, status: 'in_progress' });
    const content = [{ type: 'diff', path, oldText: 'one\n', newText: 'two\n' }];
    const { outcome } = await client.request(back.session.requestPermission, {
      ...{ sessionId, options, toolCall: { toolCallId: 't1', title: 'Change a.txt?', content } },
    });
    if (outcome.optionId === '0') writeFileSync(path, 'two\n');
    const done = { sessionUpdate: 'tool_call_update', toolCallId: 't1' };
    await tell({ ...done, status: outcome.optionId === '0' ? 'completed' : 'failed', content });
    await say(outcome.outcome === 'cancelled' ? 'Stopped.' : 'Done.');
    return { stopReason: 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
