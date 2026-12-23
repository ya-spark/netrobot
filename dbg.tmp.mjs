import { fakeCore } from '@netrobot/plugin-sdk/testing';
import { runtimeCore } from '/home/user/public/netrobot/packages/plugin-sdk/dist/testing/runtime-kit.js';
import { langgraph } from '/home/user/public/netrobot/plugins/runtime/langgraph/dist/index.js';
const { FakeTools } =
  await import('/home/user/public/netrobot/packages/plugin-sdk/dist/testing/runtime-kit.js');
const tools = new FakeTools();
const core = fakeCore(runtimeCore(tools));
const r = await langgraph().start(core);
const scope = core.scope({ userId: 'owner', agentId: 'agent-1', jobId: 'j1' });
const { id } = await core.chats.add(
  scope,
  { chatId: 'c', from: 'user', text: process.argv[2] },
  'k',
);
await r.start(scope, {
  id: 'j1',
  agentId: 'agent-1',
  chatId: 'c',
  messageId: id,
  from: { type: 'person', id: 'owner' },
});
for await (const s of r.watch(scope, 'j1')) console.log(s);
console.log(await r.status(scope, 'j1'));

if (tools.asked.length) {
  tools.allow(tools.asked[0]);
  await r.continue(scope, 'j1', [{ approvalId: tools.asked[0], answer: 'allow' }]);
  for await (const s of r.watch(scope, 'j1')) console.log(s);
  console.log(await r.status(scope, 'j1'), tools.did);
}
