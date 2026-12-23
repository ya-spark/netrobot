export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Id = string;
/** ISO 8601, in UTC. */
export type Time = string;

export interface Page<T> {
  items: T[];
  /** Pass this as `after` to get the next page. Missing on the last one. */
  next?: string;
}

/** Who a call is for. The core issues it, and checks it on every call. */
export interface Scope {
  readonly token: string;
  readonly workspaceId: Id;
  readonly userId?: Id;
  readonly agentId?: Id;
  readonly jobId?: Id;
}
