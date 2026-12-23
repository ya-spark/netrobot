import type { Automation, Core, Rule } from '../index.js';
import { healthy, PluginFailure } from '../index.js';
import { records } from './records.js';

/** Keeps schedules, but never starts anything. */
export async function exampleAutomation(core: Core): Promise<Automation> {
  const rules = records<Rule>(core.store, 'rules');
  return {
    ...healthy,
    list: rules.all,
    async save(scope, rule) {
      if ('cron' in rule.on) check(rule.on);
      return rules.save(scope, rule);
    },
    delete: rules.delete,
    history: async () => ({ items: [] }),
    export: rules.each,
    import: rules.import,
  };
}

function check({ cron, timeZone }: { cron: string; timeZone: string }) {
  if (!/^(\S+ ){4}\S+$/.test(cron)) {
    throw new PluginFailure('invalid', `"${cron}" is not a time that can repeat.`);
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    throw new PluginFailure('invalid', `"${timeZone}" is not a time zone.`);
  }
}
