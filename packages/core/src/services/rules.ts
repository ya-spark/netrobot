import {
  alwaysAsk,
  type Approval,
  type Effect,
  type Id,
  type Json,
  type Permission,
  PluginFailure,
  type RuleView,
  type Safety,
  type Scope,
  type Waiting,
} from '@netrobot/contracts';
import type { PluginPackage } from '../packages.js';
import type { Plugins } from '../plugins.js';
import type { Gate } from './gate.js';
import { librariesId } from './documents.js';
import type { Scopes } from './scopes.js';

export interface RulesOptions {
  scopes: Scopes;
  packages: PluginPackage[];
  plugins: () => Plugins;
  gate: () => Gate;
  /** The names of libraries. */
  libraries: (scope: Scope, ids: Id[]) => Promise<string[]>;
}

type Choice = Pick<Permission, 'agentId' | 'action' | 'only' | 'until'>;

const doing: Record<Effect, string> = {
  read: 'read anything',
  draft: 'write drafts',
  change: 'make small changes',
  send: 'send anything',
  post: 'post anything',
  spend: 'pay for anything',
  delete: 'move anything to a bin',
  erase: 'delete anything for good',
  run: 'run commands and tools',
};

const libraryWords: Record<string, string> = {
  search_documents: 'search documents',
  list_documents: 'list documents',
  read_document: 'read documents',
  save_document: 'save new documents',
  change_document: 'change documents',
};

/** The Permissions and Approvals screens. Only a signed-in person changes anything here. */
export class Rules {
  constructor(private readonly options: RulesOptions) {}

  /** A rule as a person would say it, with no ids or internal names. */
  async describe(scope: Scope, rule: Choice & { answer?: Permission['answer'] }): Promise<string> {
    const { agentId, action, only, answer = 'allow', until } = rule;
    const who = agentId === 'every' ? 'Every agent' : await this.agent(scope, agentId);
    const may = { allow: 'may', ask: 'must ask before it can', deny: 'may not' }[answer];
    let words = `${who} ${may} ${this.what(action)}`;
    for (const [name, values] of Object.entries(only)) {
      if (name === 'account') words += ` with ${await this.accounts(scope, values)}`;
      else if (name === 'recipient') words += ` to ${values.join(', ')}`;
      else if (name === 'library') {
        const libraries = await this.options.libraries(scope, values);
        words += ` in ${libraries.map((library) => `"${library}"`).join(', ')}`;
      } else words += `, only for ${name} ${values.join(', ')}`;
    }
    return until === undefined ? words : `${words}, until ${until.slice(0, 10)}`;
  }

  async list(scope: Scope): Promise<RuleView[]> {
    this.person(scope);
    const rules = await (await this.safety()).rules(scope);
    return Promise.all(
      rules.map(async (rule) => ({ ...rule, text: await this.describe(scope, rule) })),
    );
  }

  async save(
    scope: Scope,
    rule: Choice & { id?: Id; answer: Permission['answer'] },
  ): Promise<void> {
    this.person(scope);
    if (rule.answer === 'allow' && this.asksAlways(rule.action)) {
      throw new PluginFailure(
        'not_allowed',
        'Payments and permanent deletion ask every time, so no rule can allow them.',
      );
    }
    await (await this.safety()).saveRule(scope, rule);
    await this.recheck(scope);
  }

  async delete(scope: Scope, id: Id): Promise<void> {
    this.person(scope);
    await (await this.safety()).deleteRule(scope, id);
    await this.recheck(scope);
  }

  /** What waits for the person, with the rules they can choose to keep. */
  async waiting(scope: Scope): Promise<Waiting[]> {
    this.person(scope);
    const waiting = await this.options.gate().waiting(scope);
    if (waiting.length === 0) return [];
    const asked: Approval[] = await (await this.safety()).waiting(scope);
    return Promise.all(
      waiting.map(async (item) => {
        const suggested = asked.find(({ id }) => id === item.approvalId)?.suggested ?? [];
        return {
          ...item,
          suggested: await Promise.all(
            suggested.map(async (choice) => ({
              ...choice,
              text: await this.describe(scope, choice),
            })),
          ),
        };
      }),
    );
  }

  async answer(
    scope: Scope,
    approvalId: Id,
    answer: 'allow' | 'deny',
    keep?: Choice,
    edited?: Json,
  ): Promise<void> {
    this.person(scope);
    await this.options.gate().answer(scope, approvalId, answer, keep, edited);
    if (keep) await this.recheck(scope);
  }

  /** A changed rule also settles what was still waiting. */
  private async recheck(scope: Scope): Promise<void> {
    const safety = await this.safety();
    const { workspaceId } = this.options.scopes.check(scope);
    const gate = this.options.gate();
    for (const { approvalId, agentId, action } of await gate.waiting(scope)) {
      const asker = this.options.scopes.make({ workspaceId, ...(agentId && { agentId }) });
      const now = await safety.preview(asker, action);
      if (now === 'ask' || (now === 'allow' && alwaysAsk.includes(action.effect))) continue;
      // One that was answered in the meantime is no longer waiting.
      await gate.answer(scope, approvalId, now).catch(() => undefined);
    }
  }

  private safety(): Promise<Safety> {
    return this.options.plugins().use('safety');
  }

  private asksAlways(action: Permission['action']): boolean {
    return typeof action !== 'string' && alwaysAsk.includes(action.effect);
  }

  private what(action: Permission['action']): string {
    if (typeof action !== 'string') return doing[action.effect];
    const [pluginId, ...rest] = action.split('.');
    const found = this.options.packages.find(({ manifest }) => manifest.id === pluginId);
    const name = found?.manifest.name;
    const tool = rest.join('.');
    if (pluginId === librariesId) return libraryWords[tool] ?? 'use libraries';
    if (name === undefined || tool === '') return `do "${action}"`;
    if (found!.manifest.type === 'channels' && tool === 'send') return `send messages with ${name}`;
    return `use "${tool.replace(/[_-]+/g, ' ')}" from ${name}`;
  }

  private async agent(scope: Scope, id: Id): Promise<string> {
    const agents = await this.options.plugins().use('agents');
    return (await agents.get(scope, id))?.name ?? 'A deleted agent';
  }

  private async accounts(scope: Scope, signIns: string[]): Promise<string> {
    const gateways = await this.options
      .plugins()
      .use('gateways')
      .then((plugin) => plugin.list(scope))
      .catch(() => []);
    const names = gateways
      .filter(({ tools }) => tools.some(({ signInId }) => signIns.includes(signInId ?? '')))
      .map(({ name }) => `"${name}"`);
    return names.length > 0 ? `the account in ${names.join(' or ')}` : 'one account';
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'A person must do this.');
    }
  }
}
