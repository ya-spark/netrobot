import type { Agent, Gateway, MemoryItem, Rule, Scope } from '@netrobot/contracts';
import { all, assert, fails, type Kit, same, stream } from './kit.js';

type MovableType = 'agents' | 'memory' | 'gateways' | 'automation' | 'safety';

/** Moves everything to a new copy, as when a plugin is replaced, and compares. */
function moves<T extends MovableType>(
  kit: Kit<T>,
  fill: (
    plugin: Parameters<Parameters<Kit<T>['with']>[1]>[0]['plugin'],
    scope: Scope,
  ) => Promise<{ id: string }[]>,
) {
  kit.with('moves all its data to another copy, unchanged', async (from) => {
    const scope = from.core.scope({ userId: 'owner' });
    const byId = (list: { id: string }[]) => list.sort((a, b) => (a.id < b.id ? -1 : 1));
    const made = await fill(from.plugin, scope);
    const items = await all(from.plugin.export(scope) as AsyncIterable<{ id: string }>);
    same(byId(items), byId(made), 'export()');
    await kit.start(async (to) => {
      const target = to.core.scope({ userId: 'owner' });
      const { moved, left } = await to.plugin.import(target, stream(items) as never);
      same({ moved, left }, { moved: items.length, left: [] }, 'import()');
      const after = await all(to.plugin.export(target) as AsyncIterable<{ id: string }>);
      same(byId(after), byId(items), 'After the move');
    });
  });
}

export function agentsKit(kit: Kit<'agents'>) {
  const helper: Omit<Agent, 'id'> = {
    name: 'Helper',
    role: 'Assistant',
    instructions: 'Help.',
    gatewayIds: ['gateway-1'],
    skillIds: [],
  };
  kit.with('creates, changes and deletes an agent', async ({ core, plugin, restart }) => {
    const scope = core.scope({ userId: 'owner' });
    const { id, ...made } = await plugin.create(scope, helper);
    same(made, helper, 'create()');
    same(await plugin.get(scope, id), { id, ...helper }, 'get()');
    const changed = await plugin.update(scope, id, { name: 'Renamed' });
    same(changed, { id, ...helper, name: 'Renamed' }, 'update()');
    const again = await restart();
    same(await again.list(scope), [changed], 'list() after a restart');
    await again.delete(scope, id);
    same(await again.get(scope, id), undefined, 'get() after delete()');
    same(await again.list(scope), [], 'list() after delete()');
  });
  kit.with('refuses to change an agent that does not exist', async ({ core, plugin }) => {
    const error = await fails(plugin.update(core.scope(), 'nobody', { name: 'x' }), 'update()');
    same(error.code, 'not_found', 'The error code');
  });
  kit.with('makes agents from templates, and leaves the template alone', async (started) => {
    const { core, plugin } = started;
    const scope = core.scope({ userId: 'owner' });
    const before = await plugin.templates(scope);
    const [template] = before;
    if (template) {
      const agent = await plugin.create(scope, { templateId: template.templateId });
      same(agent.instructions, template.instructions, 'Instructions');
      await plugin.update(scope, agent.id, { instructions: 'Something else' });
      same(await plugin.templates(scope), before, 'Templates after changing the agent');
    }
    const error = await fails(plugin.create(scope, { templateId: 'none' }), 'An unknown template');
    same(error.code, 'not_found', 'The error code');
  });
  kit.with('saves and deletes skills', async ({ core, plugin }) => {
    const scope = core.scope({ userId: 'owner' });
    const skill = await plugin.saveSkill(scope, {
      name: 'tidy',
      description: 'Tidies up',
      text: '---\nname: tidy\n---\nTidy up.',
      files: [],
      madeBy: 'person',
    });
    same(await plugin.skills(scope), [skill], 'skills()');
    const changed = await plugin.saveSkill(scope, { ...skill, description: 'Tidies more' });
    same(await plugin.skills(scope), [changed], 'skills() after a change');
    await plugin.deleteSkill(scope, skill.id);
    same(await plugin.skills(scope), [], 'skills() after deleteSkill()');
  });
  kit.with('keeps workspaces apart', async ({ core, plugin }) => {
    const { id } = await plugin.create(core.scope(), helper);
    const other = core.scope({ workspaceId: 'workspace-2' });
    same(await plugin.get(other, id), undefined, 'get() from another workspace');
    same(await plugin.list(other), [], 'list() from another workspace');
  });
  moves(kit, async (plugin, scope) => {
    const first = await plugin.create(scope, helper);
    return [first, await plugin.create(scope, { ...helper, name: 'Second', avatar: 'owl' })];
  });
}

export function memoryKit(kit: Kit<'memory'>) {
  const memory = (text: string): Omit<MemoryItem, 'id' | 'savedAt'> => ({
    text,
    layer: 'user',
    ownerId: 'owner',
    source: { type: 'message', id: 'message-1' },
    sensitive: false,
  });
  kit.with('saves, recalls, changes and deletes', async ({ core, plugin, restart }) => {
    const scope = core.scope({ userId: 'owner' });
    const tea = await plugin.save(scope, memory('The owner likes green tea'));
    await plugin.save(scope, memory('The office is in Sydney'));
    assert(!Number.isNaN(Date.parse(tea.savedAt)), 'savedAt must be a time');
    const again = await restart();
    same((await again.recall(scope, 'green tea', 1))[0], tea, 'recall() after a restart');
    const changed = await again.update(scope, tea.id, 'The owner likes black tea');
    same(changed.text, 'The owner likes black tea', 'update()');
    same(changed.source, tea.source, 'The source after update()');
    const sorted = await again.update(scope, tea.id, changed.text, 'Food');
    same(sorted.group, 'Food', 'The group after update()');
    const later = await again.update(scope, tea.id, changed.text);
    same(later.group, 'Food', 'The group after update() without one');
    await again.delete(scope, tea.id);
    const left = [
      ...(await again.recall(scope, 'black tea', 10)),
      ...(await again.list(scope, {})).items,
    ];
    assert(!left.some(({ id }) => id === tea.id), 'A deleted memory was still found');
  });
  kit.with('follows a correction', async ({ core, plugin }) => {
    const scope = core.scope({ userId: 'owner' });
    const wrong = await plugin.save(scope, memory('The meeting is on Monday'));
    const right = await plugin.save(scope, {
      ...memory('The meeting is on Tuesday'),
      corrects: wrong.id,
    });
    const found = await plugin.recall(scope, 'the meeting', 10);
    same(
      found.map(({ id }) => id),
      [right.id],
      'recall() after a correction',
    );
    await plugin.delete(scope, right.id);
    same(await plugin.recall(scope, 'the meeting', 10), [], 'recall() after deleting it');
    same((await plugin.list(scope, {})).items, [], 'list() after deleting it');
  });
  kit.with("keeps an agent's own notes from other agents", async ({ core, plugin }) => {
    const mine = core.scope({ agentId: 'agent-1' });
    const note = { ...memory('Answer in French'), layer: 'agent' as const, ownerId: 'agent-1' };
    const { id } = await plugin.save(mine, note);
    same((await plugin.recall(mine, 'French', 5))[0]?.id, id, 'recall() by its own agent');
    const other = core.scope({ agentId: 'agent-2' });
    same(await plugin.recall(other, 'French', 5), [], 'recall() by another agent');
  });
  kit.with('recalls only from the memories asked for', async ({ core, plugin }) => {
    const scope = core.scope({ agentId: 'agent-1' });
    const client = { ...memory('The meeting is at noon'), layer: 'named' as const };
    const { id } = await plugin.save(scope, { ...client, ownerId: 'client' });
    await plugin.save(scope, { ...client, ownerId: 'other' });
    await plugin.save(scope, memory('The meeting is in Sydney'));
    const found = await plugin.recall(scope, 'the meeting', 1, ['client']);
    same(
      found.map((item) => item.id),
      [id],
      'recall() from one memory',
    );
    same((await plugin.recall(scope, 'the meeting', 9, [])).length, 0, 'recall() from none');
  });
  kit.with('lists one layer at a time', async ({ core, plugin }) => {
    const scope = core.scope({ userId: 'owner', agentId: 'agent-1' });
    await plugin.save(scope, memory('About the owner'));
    const own = await plugin.save(scope, {
      ...memory('How to do the job'),
      layer: 'agent',
      ownerId: 'agent-1',
    });
    same((await plugin.list(scope, { layer: 'agent' })).items, [own], 'list()');
  });
  kit.with('keeps workspaces apart', async ({ core, plugin }) => {
    const { id } = await plugin.save(core.scope(), memory('A secret plan'));
    const other = core.scope({ workspaceId: 'workspace-2' });
    same(await plugin.recall(other, 'secret plan', 10), [], 'recall() from another workspace');
    same((await plugin.list(other, {})).items, [], 'list() from another workspace');
    const error = await fails(plugin.update(other, id, 'Changed'), 'update() from another one');
    same(error.code, 'not_found', 'The error code');
  });
  moves(kit, async (plugin, scope) => {
    const first = await plugin.save(scope, memory('One'));
    const second = { ...memory('Two'), corrects: first.id, sensitive: true };
    return [first, await plugin.save(scope, second)];
  });
}

export function gatewaysKit(
  kit: Kit<'gateways'>,
  link: { gatewayId: string; toolPluginId: string },
) {
  const gateway = (toolPluginId: string): Omit<Gateway, 'id'> => ({
    name: 'Everyday',
    tools: [{ pluginId: toolPluginId }],
  });
  kit.with('saves, lists and deletes', async ({ core, plugin, restart }) => {
    const scope = core.scope({ userId: 'owner' });
    const made = await plugin.save(scope, gateway(link.toolPluginId));
    const changed = await plugin.save(scope, { ...made, name: 'Renamed' });
    const again = await restart();
    same(await again.list(scope), [changed], 'list() after a restart');
    await again.delete(scope, made.id);
    same(await again.list(scope), [], 'list() after delete()');
  });
  kit.with('gives an agent only the tools behind its own gateways', async ({ core, plugin }) => {
    const owner = core.scope({ userId: 'owner' });
    const linked = core.scope({ agentId: 'linked', jobId: 'job-1' });
    const unlinked = core.scope({ agentId: 'unlinked', jobId: 'job-2' });
    await plugin.save(owner, { ...gateway(link.toolPluginId), id: link.gatewayId });
    const [tool] = await plugin.toolsFor(linked);
    assert(tool !== undefined, 'A linked agent has no tools');
    same(await plugin.toolsFor(unlinked), [], 'Tools of an agent that is not linked');
    const call = { id: 'call-1', tool: tool.name, input: { text: 'hello' } };
    same(await plugin.call(linked, call), { text: 'hello' }, 'call()');
    const error = await fails(plugin.call(unlinked, call), 'A call by an agent that is not linked');
    assert(['not_allowed', 'not_found'].includes(error.code), `Wrong error: ${error.code}`);
    await fails(plugin.call(linked, { ...call, tool: 'nothing' }), 'An unknown tool');
  });
  moves(kit, async (plugin, scope) => {
    const first = await plugin.save(scope, gateway(link.toolPluginId));
    return [first, await plugin.save(scope, { name: 'Empty', tools: [] })];
  });
}

export function automationKit(kit: Kit<'automation'>) {
  const daily: Omit<Rule, 'id'> = {
    name: 'Every morning',
    on: { type: 'time', cron: '0 8 * * *', timeZone: 'Australia/Sydney' },
    start: { type: 'agent', agentId: 'agent-1', text: 'Sort my inbox' },
    paused: true,
  };
  kit.with('saves, lists and deletes', async ({ core, plugin, restart }) => {
    const scope = core.scope({ userId: 'owner' });
    const made = await plugin.save(scope, daily);
    const changed = await plugin.save(scope, { ...made, name: 'At eight' });
    const again = await restart();
    same(await again.list(scope), [changed], 'list() after a restart');
    same((await again.history(scope, made.id)).items, [], 'history() before any run');
    await again.delete(scope, made.id);
    same(await again.list(scope), [], 'list() after delete()');
  });
  kit.with('refuses a time or a time zone it cannot follow', async ({ core, plugin }) => {
    for (const change of [{ cron: 'whenever' }, { timeZone: 'Nowhere/Here' }]) {
      const rule = { ...daily, on: { ...daily.on, ...change } as Rule['on'] };
      const error = await fails(plugin.save(core.scope(), rule), JSON.stringify(change));
      same(error.code, 'invalid', 'The error code');
    }
  });
  moves(kit, async (plugin, scope) => [await plugin.save(scope, daily)]);
}

export function movesRules(kit: Kit<'safety'>) {
  moves(kit, async (plugin, scope) => [
    await plugin.saveRule(scope, {
      agentId: 'every',
      action: 'email.send',
      only: { recipient: ['sam@example.com'] },
      answer: 'allow',
    }),
  ]);
}
