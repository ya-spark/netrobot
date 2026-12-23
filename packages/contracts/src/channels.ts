import type { Id, Scope, Time } from './basics.js';
import type { Base } from './plugin.js';

export interface Incoming {
  chatId: Id;
  senderId: Id;
  senderName: string;
  text: string;
  files: Id[];
  at: Time;
}

export interface Channel extends Base {
  /** Messages waiting to be handled. The core checks the sender before any agent sees one. */
  incoming(): AsyncIterable<Incoming>;
  /** Sending again with the same key does nothing. */
  send(
    scope: Scope,
    chatId: Id,
    message: { text: string; files?: Id[]; approvalId?: Id },
    key: string,
  ): Promise<void>;
}
