import type { SheetChange } from './sheets.js';
import type { Slide } from './slides.js';

/** What a comment is about. With nothing in it, it is about all of the artefact. */
export interface CommentPlace {
  /** The words in a document, and those right before them, which tell two of the same apart. */
  quote?: string;
  before?: string;
  /** A slide, and a spot on it in parts of its width and height. */
  slideId?: string;
  x?: number;
  y?: number;
  /** Cells of a sheet, and where they are now. An empty text is that they are gone. */
  partId?: string;
  tabId?: string;
  cells?: string;
}

/** One change that an agent proposes. */
export type ArtefactEdit =
  | { old: string; new: string }
  /** The slide as it would be, and as it was when the agent saw it. */
  | { do: 'replace'; slideId: string; was: Slide; slide: Slide }
  /** After the slide with this id, or before the first with none. */
  | { do: 'add'; slideId?: string; slide: Slide }
  | { do: 'remove'; slideId: string; was: Slide }
  /** In a sheet, with what was typed in those cells when the agent saw them. */
  | { changes: SheetChange[]; was: Record<string, string> };

export interface ArtefactComment {
  id: string;
  at: string;
  by: string;
  from: 'you' | 'person' | 'agent';
  text: string;
  /** Nobody else who can open the artefact sees it. */
  onlyMe: boolean;
  /** What the agent would change, and what the person said to it. */
  edits?: ArtefactEdit[];
  state?: 'open' | 'accepted' | 'rejected';
}

export interface CommentThread {
  id: string;
  place: CommentPlace;
  resolved: boolean;
  comments: ArtefactComment[];
}

export interface ArtefactComments {
  threads: CommentThread[];
  /** The agent that goes through some of them now. */
  working?: { agent: string; threadIds: string[] };
  /** Why the last time did not work out. */
  problem?: string;
}
