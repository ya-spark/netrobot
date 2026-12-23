import type { Action, Answer, Approval, Core, Permission, Safety, Scope } from '../index.js';
import { alwaysAsk, healthy, PluginFailure } from '../index.js';
import { records } from './records.js';

type Asked = Pick<Action, 'name' | 'effect' | 'targets'>;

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

export async function exampleSafety(core: Core): Promise<Safety> {
  const rules = records<Permission>(core.store, 'rules');
  const approvals = records<Approval>(core.store, 'approvals');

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
    return { answer: ['read', 'draft', 'change'].includes(action.effect) ? 'allow' : 'ask' };
  }

  async function saveRule(scope: Scope, rule: Parameters<Safety['saveRule']>[1]) {
    return rules.save(scope, {
      ...rule,
      madeBy: scope.userId ?? 'unknown',
      madeAt: new Date().toISOString(),
    });
  }

  return {
    ...healthy,
    async decide(scope, action) {
      const { answer, rule } = await answerTo(scope, action);
      const from = rule && { ruleId: rule.id };
      if (answer === 'allow') return { answer, ...from };
      if (answer === 'deny') return { answer, ...from, reason: 'A rule does not allow this.' };
      const agentId = scope.agentId ?? '';
      const { name, targets } = action;
      const approval = await approvals.save(scope, {
        agentId,
        jobId: scope.jobId ?? '',
        action,
        askedAt: new Date().toISOString(),
        suggested: alwaysAsk.includes(action.effect)
          ? []
          : [
              { agentId, action: name, only: targets },
              { agentId, action: name, only: {} },
            ],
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
