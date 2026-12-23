import type { Action, Answer, Effect, Interfaces, Permission, Scope } from '@netrobot/contracts';
import { assert, type Kit, same } from './kit.js';
import { movesRules } from './data-kits.js';

const send = (recipient: string[], effect: Effect = 'send'): Action => ({
  name: `email.${effect}`,
  effect,
  summary: `Email to ${recipient.join(' and ')}`,
  details: { recipient, text: 'Hello' },
  targets: { recipient },
});

type RuleInput = Partial<Pick<Permission, 'agentId' | 'action' | 'only' | 'until'>>;

export function safetyKit(kit: Kit<'safety'>) {
  const decides = (
    name: string,
    rules: [Answer, RuleInput?][],
    cases: [Action, Answer][],
    agentId = 'agent-1',
  ) =>
    kit.with(name, async ({ core, plugin }) => {
      const owner = core.scope({ userId: 'owner' });
      const agent = core.scope({ agentId, jobId: 'job-1' });
      for (const [answer, rule] of rules) await save(plugin, owner, answer, rule);
      for (const [action, expected] of cases) {
        same((await plugin.decide(agent, action)).answer, expected, action.summary);
        same(await plugin.preview(agent, action), expected, `preview() of ${action.summary}`);
      }
    });

  const every = (effect: Effect): [Action, Answer] => [
    send(['sam'], effect),
    ['read', 'draft', 'change'].includes(effect) ? 'allow' : 'ask',
  ];
  decides(
    'with no rule, allows small things and asks about the rest',
    [],
    (['read', 'draft', 'change', 'send', 'post', 'spend', 'delete', 'erase', 'run'] as const).map(
      every,
    ),
  );
  decides(
    'follows a rule for one target, and not for others',
    [['allow', { only: { recipient: ['sam'] } }]],
    [
      [send(['sam']), 'allow'],
      [send(['ana']), 'ask'],
      [send(['sam', 'ana']), 'ask'],
    ],
  );
  decides(
    'puts deny above ask, and ask above allow',
    [
      ['allow'],
      ['ask', { only: { recipient: ['ana'] } }],
      ['deny', { only: { recipient: ['bob'] } }],
    ],
    [
      [send(['sam']), 'allow'],
      [send(['sam', 'ana']), 'ask'],
      [send(['sam', 'ana', 'bob']), 'deny'],
    ],
  );
  decides(
    'asks before every payment and permanent deletion, whatever the rules say',
    [
      ['allow', { action: { effect: 'spend' } }],
      ['allow', { action: { effect: 'erase' } }],
      ['allow', { action: 'email.erase' }],
    ],
    [
      [send(['sam'], 'spend'), 'ask'],
      [send(['sam'], 'erase'), 'ask'],
    ],
  );
  decides(
    'still lets a rule deny a payment',
    [['deny', { action: { effect: 'spend' } }]],
    [[send(['sam'], 'spend'), 'deny']],
  );
  decides(
    'keeps a rule to its own agent, and stops at its end date',
    [
      ['allow', { agentId: 'agent-2' }],
      ['allow', { until: '2020-01-01T00:00:00.000Z' }],
    ],
    [[send(['sam']), 'ask']],
  );

  kit.with('lists what is waiting until it is answered', async ({ core, plugin, restart }) => {
    const owner = core.scope({ userId: 'owner' });
    const agent = core.scope({ agentId: 'agent-1', jobId: 'job-1' });
    const action = send(['sam']);
    const decision = await plugin.decide(agent, action);
    assert(decision.answer === 'ask', 'It should ask');
    const again = await restart();
    const [approval, ...others] = await again.waiting(owner);
    assert(approval !== undefined && others.length === 0, 'waiting() should have one approval');
    same(approval.id, decision.approvalId, 'The approval id');
    same(approval.action, action, 'What will happen');
    same([approval.agentId, approval.jobId], ['agent-1', 'job-1'], 'Who asked');
    await again.answer(owner, approval.id, 'allow');
    same(await again.waiting(owner), [], 'waiting() after the answer');
    same(await again.rules(owner), [], 'Allow once must not save a rule');
    same((await again.decide(agent, action)).answer, 'ask', 'The next one');
  });
  kit.with('saves a rule only when asked to keep the answer', async ({ core, plugin }) => {
    const owner = core.scope({ userId: 'owner' });
    const agent = core.scope({ agentId: 'agent-1', jobId: 'job-1' });
    await plugin.decide(agent, send(['sam']));
    const [approval] = await plugin.waiting(owner);
    const [narrowest] = approval!.suggested;
    assert(narrowest !== undefined, 'It should suggest a rule');
    same(
      narrowest,
      { agentId: 'agent-1', action: 'email.send', only: { recipient: ['sam'] } },
      'The narrowest suggestion',
    );
    await plugin.answer(owner, approval!.id, 'allow', narrowest);
    same((await plugin.decide(agent, send(['sam']))).answer, 'allow', 'The same again');
    const [rule] = await plugin.rules(owner, 'agent-1');
    same([rule?.answer, rule?.madeBy], ['allow', 'owner'], 'The rule');
    await plugin.deleteRule(owner, rule!.id);
    same((await plugin.decide(agent, send(['sam']))).answer, 'ask', 'After deleting the rule');
  });
  kit.with('never suggests a rule for a payment', async ({ core, plugin }) => {
    const agent = core.scope({ agentId: 'agent-1', jobId: 'job-1' });
    await plugin.decide(agent, send(['shop'], 'spend'));
    const [approval] = await plugin.waiting(core.scope({ userId: 'owner' }));
    same(approval?.suggested, [], 'Suggestions');
  });
  kit.with('keeps workspaces apart', async ({ core, plugin }) => {
    await save(plugin, core.scope({ userId: 'owner' }), 'allow');
    const other = core.scope({ workspaceId: 'workspace-2', agentId: 'agent-1', jobId: 'job-1' });
    same((await plugin.decide(other, send(['sam']))).answer, 'ask', 'In another workspace');
  });
  movesRules(kit);
}

function save(plugin: Interfaces['safety'], scope: Scope, answer: Answer, rule: RuleInput = {}) {
  return plugin.saveRule(scope, {
    agentId: 'every',
    action: 'email.send',
    only: {},
    answer,
    ...rule,
  });
}
