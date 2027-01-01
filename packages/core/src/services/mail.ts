import { randomUUID } from 'node:crypto';
import { type Id, PluginFailure, type Scope } from '@netro-runtime/contracts';
import type { ActivityLog, NetroRuntime, Plugins, Scopes } from '@netro-runtime/core';
import type { Letter } from '@netrobot/api';

const gmail = 'gmail';

export interface MailOptions {
  scopes: Scopes;
  activity: ActivityLog;
  plugins: () => Plugins;
  connections: () => NetroRuntime['connections'];
}

/** Sends what the person has read and pressed Send on, from their own mailbox. */
export class Mail {
  constructor(private readonly options: MailOptions) {}

  async isConnected(scope: Scope): Promise<boolean> {
    return (await this.account(scope)) !== undefined;
  }

  async send(scope: Scope, { to, subject, text }: Letter): Promise<void> {
    const { userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only a person can send this.');
    }
    const signInId = await this.account(scope);
    if (signInId === undefined) {
      throw new PluginFailure('invalid', 'Connect Gmail first, under Gateways.');
    }
    const tools = await this.options.plugins().use('tools', gmail, signInId);
    await tools.call(scope, {
      id: randomUUID(),
      tool: 'send_message',
      input: { to: [to], subject, body: text },
      approved: true,
    });
    await this.options.activity.add(scope, {
      by: { type: 'user', id: userId },
      pluginId: gmail,
      action: 'mail.sent',
      summary: `Sent "${subject}" to ${to}`,
      ...{ result: 'done', decidedBy: { userId } },
    });
  }

  /** The mailbox that a gateway has. */
  private async account(scope: Scope): Promise<Id | undefined> {
    const plugins = this.options.plugins();
    if (!plugins.status().some(({ id }) => id === gmail)) return undefined;
    if (!(await this.options.connections().signedIn(scope, gmail))) return undefined;
    const all = await (await plugins.use('gateways')).list(scope);
    return all
      .flatMap(({ tools }) => tools)
      .find(({ pluginId, signInId }) => {
        return pluginId === gmail && signInId !== undefined;
      })?.signInId;
  }
}
