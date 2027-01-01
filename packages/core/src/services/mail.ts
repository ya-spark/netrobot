import { randomUUID } from 'node:crypto';
import { type Id, PluginFailure, type Scope } from '@netro-runtime/contracts';
import type { ActivityLog, NetroRuntime, Plugins, Scopes } from '@netro-runtime/core';
import type { Letter } from '@netrobot/api';

const gmail = 'gmail';
/** What Gmail takes, with all files together. */
const mostBytes = 25 * 1024 * 1024;
const mostTo = 50;

export interface MadeFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}
type Mailing = Omit<Letter, 'to'> & { to: string[]; files?: MadeFile[] };

const invalid = (message: string) => new PluginFailure('invalid', message);

/** The addresses that someone typed, with commas or spaces between them. */
export function addressesIn(typed: string): string[] {
  const all = [...new Set(typed.split(/[\s,;]+/).filter(Boolean))];
  const wrong = all.find((one) => one.length > 200 || !/^[^@<>"]+@[^@<>"]+$/.test(one));
  if (wrong !== undefined) throw invalid(`"${wrong.slice(0, 60)}" is not an email address.`);
  if (all.length === 0) throw invalid('Give an email address.');
  if (all.length > mostTo) throw invalid(`Send it to at most ${mostTo} people at once.`);
  return all;
}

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

  /** What a person sends themselves. */
  async send(scope: Scope, mailing: Mailing): Promise<void> {
    const { userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only a person can send this.');
    }
    await this.deliver(scope, mailing);
    await this.options.activity.add(scope, {
      by: { type: 'user', id: userId },
      pluginId: gmail,
      action: 'mail.sent',
      summary: `Sent "${mailing.subject}" to ${mailing.to.join(', ')}`,
      ...{ result: 'done', decidedBy: { userId } },
    });
  }

  /** Whoever calls this has asked the person, and writes down that it was done. */
  async deliver(scope: Scope, { to, subject, text, files = [] }: Mailing): Promise<void> {
    if (files.reduce((sum, { bytes }) => sum + bytes.length, 0) > mostBytes) {
      throw invalid('That is too large for an email, which takes 25 MB. Share it instead.');
    }
    const signInId = await this.account(scope);
    if (signInId === undefined) throw invalid('Connect Gmail first, under Gateways.');
    const tools = await this.options.plugins().use('tools', gmail, signInId);
    await tools.call(scope, {
      id: randomUUID(),
      tool: 'send_message',
      input: {
        ...{ to, subject, body: text },
        ...(files.length > 0 && {
          attachments: files.map(({ name, type, bytes }) => ({
            filename: name,
            mimeType: type,
            content: Buffer.from(bytes).toString('base64'),
          })),
        }),
      },
      approved: true,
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
