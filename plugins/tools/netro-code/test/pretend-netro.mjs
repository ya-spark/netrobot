// Stands in for the program "netro", which is not part of this repository. It asks before it
// changes a.txt and before it runs a command, and says what it was allowed.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk';

if (process.argv.slice(2).join(' ') !== 'code --acp') process.exit(2);
if (process.env.PRETEND === 'broken') {
  console.error('Another Netro Code has this project open.');
  process.exit(1);
}
const { agent: calls, client: back } = methods;
let folder;
let mode;
let stopped = () => undefined;

const options = [
  { optionId: 'always', name: 'Always', kind: 'allow_always' },
  { optionId: 'yes', name: 'Once', kind: 'allow_once' },
  { optionId: 'no', name: 'No', kind: 'reject_once' },
];
agent({ name: 'pretend' })
  .onRequest(calls.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }))
  .onRequest(calls.session.new, ({ params }) => {
    if (process.env.PRETEND === 'unset') throw RequestError.authRequired();
    folder = params.cwd;
    return { sessionId: 's1' };
  })
  .onRequest(calls.session.load, ({ params }) => {
    folder = params.cwd;
    return {};
  })
  .onRequest(calls.session.setConfigOption, ({ params }) => {
    mode = params.value;
    return { configOptions: [] };
  })
  .onNotification(calls.session.cancel, () => stopped())
  .onRequest(calls.session.prompt, async ({ params, client }) => {
    const { sessionId, prompt } = params;
    const tell = (update) => client.notify(back.session.update, { sessionId, update });
    const say = (text) =>
      tell({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    const ask = async (toolCall) => {
      const { outcome } = await client.request(back.session.requestPermission, {
        ...{ sessionId, toolCall, options },
      });
      return outcome.optionId;
    };
    if (prompt[0].text === 'Take long') {
      await new Promise((done) => (stopped = done));
      return { stopReason: 'cancelled' };
    }
    await say('I will look first.');
    const path = join(folder, 'a.txt');
    const before = await readFile(path, 'utf8');
    const content = [{ type: 'diff', path, oldText: before, newText: 'two\n' }];
    const step = { toolCallId: 't1', title: 'Changing a.txt', kind: 'edit' };
    await tell({ sessionUpdate: 'tool_call', ...step, status: 'in_progress' });
    const change = await ask({ toolCallId: 't1', title: 'Change a.txt?', content });
    if (change === 'yes') {
      await writeFile(path, 'two\n');
      await tell({ sessionUpdate: 'tool_call_update', toolCallId: 't1', content });
    }
    const text = '  npm test';
    const run = await ask({
      ...{ toolCallId: 't2', title: 'Run this command?' },
      content: [{ type: 'content', content: { type: 'text', text } }],
    });
    await say(`${mode}, change ${change}, run ${run}`);
    return { stopReason: 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
