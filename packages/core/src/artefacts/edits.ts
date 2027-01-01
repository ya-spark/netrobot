import type { ArtefactContent, ArtefactEdit, Deck, DocNode, Sheet, Slide } from '@netrobot/api';
import { cleanDeck, cleanSlide } from './deck.js';
import type { ArtefactKind } from './kinds.js';
import { replaced } from './markdown.js';
import { changesIn, touched, withChanges } from './sheet.js';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The slide in an answer. What a model often forgets to say again is kept. */
function slideIn(inside: string, was?: Slide): Slide | undefined {
  try {
    const given = JSON.parse(
      inside.slice(inside.indexOf('{'), inside.lastIndexOf('}') + 1),
    ) as object;
    const { id, notes, picture } = was ?? {};
    // A picture that an agent made up is taken out when the change is saved.
    return cleanSlide({ notes, picture, ...given, id });
  } catch {
    return undefined;
  }
}

/** The changes in an answer of a model. Those that do not fit what is there are only counted. */
export function editsIn(
  kind: ArtefactKind,
  content: ArtefactContent,
  answer: string,
): { edits: ArtefactEdit[]; missed: number } {
  const edits: ArtefactEdit[] = [];
  let missed = 0;
  if (kind === 'document') {
    for (const [, old = '', next = ''] of answer.matchAll(
      /<old>([\s\S]*?)<\/old>\s*<new>([\s\S]*?)(?:<\/new>|$)/g,
    )) {
      const edit = { old: old.trim(), new: next.trim() };
      if (typeof replaced(content as DocNode, edit.old, edit.new) === 'string') missed++;
      else if (edit.old !== edit.new) edits.push(edit);
    }
    return { edits, missed };
  }
  if (kind === 'sheet') {
    const sheet = content as Sheet;
    const { changes, missed } = changesIn(sheet, answer);
    const all = { changes, was: touched(sheet, changes) };
    return { edits: changes.length > 0 ? [all] : [], missed };
  }
  const { slides } = content as Deck;
  for (const [, tag, number, inside = ''] of answer.matchAll(
    /<(slide|add|remove)\s+(?:number|after)="?(\d+)"?\s*\/?>(?:([\s\S]*?)<\/\1>)?/g,
  )) {
    const was = slides[Number(number) - 1];
    if (tag === 'add') {
      const slide = slideIn(inside);
      if (!slide || (!was && number !== '0')) missed++;
      else edits.push({ do: 'add', ...(was && { slideId: was.id }), slide });
    } else if (!was) missed++;
    else if (tag === 'remove') edits.push({ do: 'remove', slideId: was.id, was });
    else {
      const slide = slideIn(inside, was);
      if (!slide) missed++;
      else if (!same(slide, was)) edits.push({ do: 'replace', slideId: was.id, was, slide });
    }
  }
  return { edits, missed };
}

/** Only what the agent changed, so that what was written on the slide since stays. */
function merged(now: Slide, was: Slide, next: Slide): Slide | undefined {
  const result: Record<string, unknown> = { ...now };
  for (const key of Object.keys({ ...was, ...next }) as (keyof Slide)[]) {
    if (same(was[key], next[key]) || same(now[key], next[key])) continue;
    if (!same(now[key], was[key])) return undefined;
    result[key] = next[key];
  }
  return cleanSlide(result);
}

/** The content with these changes, or nothing if what they change is not there any more. */
export function withEdits(
  kind: ArtefactKind,
  content: ArtefactContent,
  edits: ArtefactEdit[],
): ArtefactContent | undefined {
  let now = content;
  for (const edit of edits) {
    if ('old' in edit) {
      if (kind !== 'document') return undefined;
      const result = replaced(now as DocNode, edit.old, edit.new);
      if (typeof result === 'string') return undefined;
      now = result;
      continue;
    }
    if ('changes' in edit) {
      const next = kind === 'sheet' && withChanges(now as Sheet, edit.changes, edit.was);
      if (!next) return undefined;
      now = next;
      continue;
    }
    if (kind !== 'slides') return undefined;
    const slides = [...(now as Deck).slides];
    const at = slides.findIndex(({ id }) => id === edit.slideId);
    if (at === -1 && edit.slideId !== undefined) return undefined;
    if (edit.do === 'add') slides.splice(at + 1, 0, edit.slide);
    else if (edit.do === 'remove') {
      if (!same(slides[at], edit.was)) return undefined;
      slides.splice(at, 1);
    } else {
      const slide = merged(slides[at]!, edit.was, edit.slide);
      if (!slide) return undefined;
      slides[at] = slide;
    }
    now = cleanDeck({ ...(now as Deck), slides });
  }
  return now;
}
