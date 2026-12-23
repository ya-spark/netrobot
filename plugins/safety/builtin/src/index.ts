import {
  type Action,
  alwaysAsk,
  type Answer,
  type Approval,
  type Core,
  definePlugin,
  healthy,
  type Json,
  type Permission,
  PluginFailure,
  type Safety,
  type Scope,
} from '@netrobot/plugin-sdk';

type Asked = Pick<Action, 'name' | 'effect' | 'targets'>;

/** With no rule, these go ahead. Everything else waits for a person. */
const small: readonly Action['effect'][] = ['read', 'draft', 'change'];

function matches(rule: Permission, action: Asked, agentId: string | undefined): boolean {
  if (rule.agentId !== 'every' && rule.agentId !== agentId) return false;
  if (rule.until !== undefined && Date.parse(rule.until) <= Date.now()) return false;
  const { action: wanted } = rule;
  if (typeof wanted === 'string' ? wanted !== action.name : wanted.effect !== action.effect) {
    return false;
  }
  const limits = Object.entries(rule.only);
  if (limits.length === 0) return true;
  if (rule.answer === 'allow') {
    // Every target must be covered, including ones the rule does not mention. And what the
    // rule is limited to must be there: an action through no account is not through this one.
    return (
      limits.every(([name]) => (action.targets[name]?.length ?? 0) > 0) &&
      Object.entries(action.targets).every(([name, values]) =>
        values.every((value) => rule.only[name]?.includes(value)),
      )
    );
  }
  return limits.some(([name, values]) =>
    values.some((value) => action.targets[name]?.includes(value)),
  );
}

function records<T extends { id: string }>(core: Core, collection: string) {
  async function* each(scope: Scope): AsyncGenerator<T> {
    let after: string | undefined;
    do {
      const page = await core.store.find(scope, collection, after === undefined ? {} : { after });
      for (const { value } of page.items) yield value as unknown as T;
      after = page.next;
    } while (after !== undefined);
  }
  const save = async (scope: Scope, item: Omit<T, 'id'> & { id?: string }) => {
    const saved = { ...item, id: item.id ?? crypto.randomUUID() } as T;
    await core.store.put(scope, collection, saved.id, saved as unknown as Json);
    return saved;
  };
  return {
    each,
    all: (scope: Scope) => Array.fromAsync(each(scope)),
    async get(scope: Scope, id: string) {
      return (await core.store.get(scope, collection, id)) as T | undefined;
    },
    save,
    delete: (scope: Scope, id: string) => core.store.delete(scope, collection, id),
    async import(scope: Scope, items: AsyncIterable<T>) {
      let moved = 0;
      for await (const item of items) {
        await save(scope, item);
        moved++;
      }
      return { moved, left: [] };
    },
  };
}

function safety(core: Core): Safety {
  const rules = records<Permission>(core, 'rules');
  const approvals = records<Approval>(core, 'approvals');

  async function answerTo(
    scope: Scope,
    action: Asked,
  ): Promise<{ answer: Answer; rule?: Permission }> {
    const found = (await rules.all(scope)).filter((rule) => matches(rule, action, scope.agentId));
    const pick = (answer: Answer) => found.find((rule) => rule.answer === answer);
    const deny = pick('deny');
    if (deny) return { answer: 'deny', rule: deny };
    if (alwaysAsk.includes(action.effect)) return { answer: 'ask' };
    const rule = pick('ask') ?? pick('allow');
    if (rule) return { answer: rule.answer, rule };
    return { answer: small.includes(action.effect) ? 'allow' : 'ask' };
  }

  /** Narrowest first: this agent with these targets, then this agent with any. */
  function suggest(agentId: string, { name, effect, targets }: Asked): Approval['suggested'] {
    if (alwaysAsk.includes(effect)) return [];
    const narrow = { agentId, action: name, only: targets };
    const wide = { agentId, action: name, only: {} };
    return Object.keys(targets).length > 0 ? [narrow, wide] : [wide];
  }

  const saveRule: Safety['saveRule'] = (scope, rule) =>
    rules.save(scope, {
      ...rule,
      madeBy: scope.userId ?? 'unknown',
      madeAt: new Date().toISOString(),
    });

  return {
    ...healthy,
    async decide(scope, action) {
      const { answer, rule } = await answerTo(scope, action);
      const from = rule && { ruleId: rule.id };
      if (answer === 'allow') return { answer, ...from };
      if (answer === 'deny') return { answer, ...from, reason: 'A rule does not allow this.' };
      const agentId = scope.agentId ?? '';
      const approval = await approvals.save(scope, {
        agentId,
        jobId: scope.jobId ?? '',
        action,
        askedAt: new Date().toISOString(),
        suggested: suggest(agentId, action),
      });
      return { answer, ...from, approvalId: approval.id };
    },
    preview: async (scope, action) => (await answerTo(scope, action)).answer,
    waiting: approvals.all,
    async rules(scope, agentId) {
      const all = await rules.all(scope);
      return all.filter(
        (rule) => agentId === undefined || ['every', agentId].includes(rule.agentId),
      );
    },
    async answer(scope, approvalId, answer, keep) {
      const approval = await approvals.get(scope, approvalId);
      if (!approval) throw new PluginFailure('not_found', 'That request is no longer waiting.');
      if (keep && answer === 'allow' && alwaysAsk.includes(approval.action.effect)) {
        throw new PluginFailure('not_allowed', 'This has to be asked every time.');
      }
      if (keep) await saveRule(scope, { ...keep, answer, approvalId });
      await approvals.delete(scope, approvalId);
    },
    saveRule,
    deleteRule: rules.delete,
    export: rules.each,
    import: rules.import,
  };
}

export default definePlugin('safety', {
  start: async (core) => safety(core),
  async stop() {},
});
