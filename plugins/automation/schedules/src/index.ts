import {
  type Automation,
  type Core,
  definePlugin,
  healthy,
  type Json,
  PluginFailure,
  type Rule,
  type Scope,
} from '@netro-runtime/plugin-sdk';
import { Cron } from 'croner';

const collection = 'rules';

/** A repeating time, or one date and time such as "2027-01-31T09:00:00". */
function check({ cron, timeZone }: { cron: string; timeZone: string }) {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    throw new PluginFailure('invalid', `"${timeZone}" is not a time zone.`);
  }
  try {
    new Cron(cron, { timezone: timeZone, paused: true }).nextRun();
  } catch {
    throw new PluginFailure('invalid', `"${cron}" is not a time.`);
  }
}

function schedules(core: Core): Automation {
  async function* each(scope: Scope): AsyncGenerator<Rule> {
    let after: string | undefined;
    do {
      const page = await core.store.find(scope, collection, after === undefined ? {} : { after });
      for (const { value } of page.items) yield value as unknown as Rule;
      after = page.next;
    } while (after !== undefined);
  }
  const put = async (scope: Scope, rule: Rule) => {
    await core.store.put(scope, collection, rule.id, rule as unknown as Json);
    return rule;
  };
  return {
    ...healthy,
    list: (scope) => Array.fromAsync(each(scope)),
    async save(scope, rule) {
      if ('cron' in rule.on) check(rule.on);
      const saved = await put(scope, { ...rule, id: rule.id ?? crypto.randomUUID() });
      await core.events.emit(scope, 'automation.changed', { ruleId: saved.id });
      return saved;
    },
    async delete(scope, id) {
      await core.store.delete(scope, collection, id);
      await core.events.emit(scope, 'automation.changed', { ruleId: id });
    },
    // The core starts the runs, and keeps their history.
    history: async () => ({ items: [] }),
    export: each,
    async import(scope, items) {
      let moved = 0;
      for await (const rule of items) {
        await put(scope, rule);
        moved++;
      }
      return { moved, left: [] };
    },
  };
}

export default definePlugin('automation', {
  start: async (core) => schedules(core),
  async stop() {},
});
