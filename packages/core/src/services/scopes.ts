import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { type Id, PluginFailure, type Scope } from '@netrobot/contracts';

export interface Who {
  workspaceId: Id;
  userId?: Id;
  agentId?: Id;
  jobId?: Id;
}

/** Makes scopes, and recognises its own. They are good until the product stops. */
export class Scopes {
  private readonly key = randomBytes(32);

  make({ workspaceId, userId, agentId, jobId }: Who): Scope {
    const who: Who = {
      workspaceId,
      ...(userId !== undefined && { userId }),
      ...(agentId !== undefined && { agentId }),
      ...(jobId !== undefined && { jobId }),
    };
    return Object.freeze({ token: this.sign(who).toString('base64url'), ...who });
  }

  /** Throws if the core did not make it, or if anything in it was changed. */
  check(scope: Scope): Scope {
    const token = Buffer.from(String(scope?.token), 'base64url');
    const right = this.sign(scope ?? {});
    if (token.length !== right.length || !timingSafeEqual(token, right)) {
      throw new PluginFailure('not_allowed', 'This call did not come from the core.');
    }
    return scope;
  }

  private sign({ workspaceId, userId, agentId, jobId }: Who): Buffer {
    const who = JSON.stringify([workspaceId, userId ?? null, agentId ?? null, jobId ?? null]);
    return createHmac('sha256', this.key).update(who).digest();
  }
}
