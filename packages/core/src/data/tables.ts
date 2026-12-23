import type { Activity, Id, Time } from '@netrobot/contracts';
import type { Generated } from 'kysely';

/**
 * The tables as they are after the last migration. Every record has a workspace, even with one
 * user, so that others can be added without a rewrite. JSON is kept as text.
 */
export interface Tables {
  secrets: {
    workspaceId: Id;
    pluginId: string;
    name: string;
    /** Encrypted. */
    value: Uint8Array;
  };
  activity: {
    seq: Generated<number>;
    id: Id;
    workspaceId: Id;
    at: Time;
    byType: Activity['by']['type'];
    byId: string;
    pluginId: string | null;
    chatId: Id | null;
    jobId: Id | null;
    action: string;
    summary: string;
    result: Activity['result'];
    decidedBy: string;
  };
  /** Choices about NetroBot itself. Those of a plugin are kept apart. */
  options: { workspaceId: Id; name: string; value: string };
}
