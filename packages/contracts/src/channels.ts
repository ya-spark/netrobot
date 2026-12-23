import type { Id, Scope, Time } from './basics.js';
import type { Base } from './plugin.js';

export interface Incoming {
  chatId: Id;
  senderId: Id;
  senderName: string;
  text: string;
  files: Id[];
  at: Time;
  /** Files that came with it, not fetched yet. Given to `file` if the sender is let in. */
  attachments?: string[];
  /** A button that was pressed to answer an approval. */
  answer?: { approvalId: Id; allow: boolean };
}

export interface Channel extends Base {
  /** Messages waiting to be handled. The core checks the sender before any agent sees one. */
  incoming(scope: Scope): AsyncIterable<Incoming>;
  /** Fetches one of a message's attachments, and gives the id the core keeps it under. */
  file(scope: Scope, attachment: string): Promise<Id | undefined>;
  /** Sending again with the same key does nothing. */
  send(
    scope: Scope,
    chatId: Id,
    message: { text: string; files?: Id[]; approvalId?: Id },
    key: string,
  ): Promise<void>;
}
