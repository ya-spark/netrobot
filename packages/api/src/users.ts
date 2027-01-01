import type { ArtefactComment, CommentPlace } from './comments.js';
import type { ArtefactContent, ArtefactRow } from './index.js';

export type SharedAccess = 'view' | 'comment';

/** Someone the owner added, who sees only what is shared with them. */
export interface UserView {
  id: string;
  name: string;
  email: string;
  /** Whether they have chosen a password, or can still do it with their invitation. */
  state: 'joined' | 'invited' | 'expired';
  lastSeen?: string;
  artefacts: { id: string; name: string; access: SharedAccess; ends?: string }[];
}

/** An email as the owner sees it before it goes, or copies it. */
export interface Letter {
  to: string;
  subject: string;
  text: string;
}

/** Who can open an artefact. */
export interface ArtefactShares {
  paused: boolean;
  /** The address to send around. Only those it is shared with can open it. */
  link: string;
  with: {
    userId: string;
    name: string;
    email: string;
    state: UserView['state'];
    access: SharedAccess;
    /** When they can no longer open it. */
    ends?: string;
  }[];
}

/** Who is signed in, for the first page. */
export type WhoAmI = { owner: true } | { owner: false; name: string; email: string };

/** An artefact as one of the users sees it. */
export type SharedRow = Pick<ArtefactRow, 'id' | 'kind' | 'name' | 'changedAt'> & {
  by: string;
  access: SharedAccess;
};
export type SharedArtefact = SharedRow & { content: ArtefactContent };

export interface SharedComments {
  threads: {
    id: string;
    place: CommentPlace;
    resolved: boolean;
    comments: Pick<ArtefactComment, 'id' | 'at' | 'by' | 'from' | 'text'>[];
  }[];
}

/** What changed, for those who have an artefact open. */
export type LiveEvent =
  | { type: 'content' | 'comments' | 'shares' | 'closed' }
  /** Only for the owner: the users who have it open. */
  | { type: 'here'; names: string[] };
