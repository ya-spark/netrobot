// A tiny product on the runtime: no web app, no sign-in, no main assistant and no schedules.
// `ask` starts a job and leaves it waiting for a yes. `allow` says yes and waits for the end.
import { fileURLToPath } from 'node:url';
import { NetroRuntime, productFolder, readPackages } from '@netrobot/core/runtime';

const [, , step, data, framework] = process.argv;
const needed = ['agents', 'models', 'memory', 'gateways', 'tools', 'safety'];
const read = (path) =>
  readPackages(fileURLToPath(new URL(path, import.meta.url)), { bundled: true });
const packages = [
  ...(await read('../test-plugins/good')).filter(({ manifest }) => needed.includes(manifest?.type)),
  ...(await read('../../../plugins')).filter(({ manifest }) => manifest?.id === framework),
];

const runtime = await NetroRuntime.open({ folder: productFolder('tiny', data), packages });
await runtime.start();
const owner = runtime.ownerScope();
const until = async (jobId, wanted) => {
  while ((await runtime.jobs.status(owner, jobId)) !== wanted) {
    await new Promise((done) => setTimeout(done, 20));
  }
};

if (step === 'ask') {
  const gateways = await runtime.plugins.use('gateways');
  const gateway = await gateways.save(owner, {
    name: 'Tools',
    tools: [{ pluginId: 'example-tools' }],
  });
  const agent = await (
    await runtime.plugins.use('agents')
  ).create(owner, {
    name: 'Helper',
    role: 'Helper',
    instructions: 'Help.',
    model: { pluginId: 'example-models', model: 'echo' },
    gatewayIds: [gateway.id],
    skillIds: [],
  });
  const [tool] = (
    await gateways.toolsFor(runtime.scopes.make({ workspaceId: 'home', agentId: agent.id }))
  ).filter(({ name }) => name.endsWith('fail') || name.endsWith('account'));
  const job = await runtime.jobs.send(owner, { agentId: agent.id, text: `use ${tool.name}` });
  await until(job.id, 'waiting');
  process.send({ job, tables: (await runtime.db.introspection.getTables()).map((t) => t.name) });
} else {
  const [waiting] = await runtime.gate.waiting(owner);
  const { jobId, chatId } = JSON.parse(process.argv[5]);
  await runtime.rules.answer(owner, waiting.approvalId, 'allow');
  await until(jobId, 'done');
  const chat = (await runtime.chats.messages(owner, chatId)).items.map(({ text }) => text);
  const { items } = await runtime.activity.list(runtime.scopes.check(owner), {});
  await runtime.stop();
  await runtime.close();
  process.send({ chat, done: items.map(({ summary, result }) => `${summary}: ${result}`) });
}
