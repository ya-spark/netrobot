import type { Id } from './basics.js';

export const errorCodes = [
  'not_found',
  'invalid',
  'not_allowed',
  'needs_approval',
  'unavailable',
  'timeout',
  'failed',
] as const;
export type ErrorCode = (typeof errorCodes)[number];

/** The only error shape that crosses between plugins. */
export interface PluginError {
  code: ErrorCode;
  /** Safe to show to a user. Never holds a secret. */
  message: string;
  /** True if the same call may work later. */
  retry: boolean;
  /** With "needs_approval". Make the same call again, with the same call id, once it is allowed. */
  approvalId?: Id;
}

/** Throw this from a plugin. Any other error reaches the caller as a plain "failed". */
export class PluginFailure extends Error implements PluginError {
  override name = 'PluginFailure';
  readonly retry: boolean;
  readonly approvalId?: Id;

  constructor(
    readonly code: ErrorCode,
    message: string,
    options: { retry?: boolean; approvalId?: Id; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.retry = options.retry ?? (code === 'unavailable' || code === 'timeout');
    if (options.approvalId !== undefined) this.approvalId = options.approvalId;
  }
}

export function isPluginError(error: unknown): error is PluginError {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message, retry } = error as Partial<PluginError>;
  return (
    errorCodes.includes(code as ErrorCode) &&
    typeof message === 'string' &&
    typeof retry === 'boolean'
  );
}

/** Hides the details of an unexpected error, because its message may hold a secret. */
export function toFailure(error: unknown): PluginFailure {
  if (error instanceof PluginFailure) return error;
  if (isPluginError(error)) {
    const { code, message, retry, approvalId } = error;
    return new PluginFailure(code, message, {
      retry,
      ...(approvalId !== undefined && { approvalId }),
    });
  }
  return new PluginFailure('failed', 'This plugin had a problem.', { cause: error });
}
