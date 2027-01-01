import type { CommentPlace, CommentThread, Slide } from '@netrobot/api';
import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import { type ReactNode, useEffect, useState } from 'react';
import type { Places } from './Comments.js';
import { words } from './words.js';
import { notes, placeOf } from './writing-parts.js';

type Noted = Pick<CommentThread, 'id' | 'place' | 'resolved'> & {
  comments: { text: string }[];
};

/** Comments on the words of a document: marks them, and finds where a new one goes. */
export function useWordPlaces(
  editor: Editor,
  all: Noted[] | undefined,
  chosen: string | undefined,
): Places {
  useEffect(() => {
    const threads = (all ?? [])
      .filter(({ resolved }) => !resolved)
      .map(({ id, place }) => ({ id, place }));
    editor.view.dispatch(editor.state.tr.setMeta(notes, { threads, chosen }));
  }, [editor, all, chosen]);
  const found = useEditorState({
    editor,
    selector: ({ editor }) =>
      notes
        .getState(editor.state)
        ?.shown.find()
        .map(({ spec }) => String(spec['id']))
        .join(' ') ?? '',
  }).split(' ');
  const place = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { from, to, empty } = editor.state.selection;
      return empty ? undefined : placeOf(editor.state.doc, from, to);
    },
  });
  const short = (text: string) => `“${text.trim().replace(/\s+/g, ' ').slice(0, 80)}”`;
  return {
    next: place?.quote
      ? { place, shown: short(place.quote) }
      : { place: {}, shown: words.wholeArtefact.document },
    nameOf: ({ quote }, threadId) =>
      quote === undefined
        ? words.wholeArtefact.document
        : quote !== '' &&
            (all?.some(({ id, resolved }) => id === threadId && resolved) ||
              found.includes(threadId))
          ? short(quote)
          : undefined,
    show: ({ id }) =>
      requestAnimationFrame(() =>
        document
          .querySelector(`.paper [data-thread="${CSS.escape(id)}"]`)
          ?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
      ),
    done: () => editor.commands.setTextSelection(editor.state.selection.to),
  };
}

/** Comments on spots of slides. `pins` goes around the open slide. */
export function useSlidePlaces(props: {
  slides: Slide[];
  slide: Slide;
  open(slideId: string): void;
  all: Noted[] | undefined;
  chosen: string | undefined;
  choose(threadId: string): void;
  /** Whether the pins are shown. */
  isOn: boolean;
}): { places: Places; pins(slide: ReactNode): ReactNode } {
  const { slides, slide, open, all, chosen, choose, isOn } = props;
  const [spot, setSpot] = useState<{ slideId: string; x: number; y: number }>();
  const [aims, setAims] = useState(false);
  const number = (slideId: string) => slides.findIndex(({ id }) => id === slideId) + 1;
  const here = spot?.slideId === slide.id ? spot : undefined;
  const shown = (all ?? []).filter(
    ({ place, resolved }) => !resolved && place.slideId === slide.id && place.x !== undefined,
  );
  const at = ({ x = 0, y = 0 }: CommentPlace) => ({ left: `${x * 100}%`, top: `${y * 100}%` });
  const places: Places = {
    next: here
      ? { place: here, shown: words.spotOn(number(slide.id)) }
      : { place: { slideId: slide.id }, shown: words.openSlide(number(slide.id)) },
    nameOf: ({ slideId }) => {
      if (slideId === undefined) return words.wholeArtefact.slides;
      return number(slideId) === 0 ? undefined : words.openSlide(number(slideId));
    },
    show: ({ place }) => place.slideId && open(place.slideId),
    done: () => setSpot(undefined),
    choose: (
      <button type="button" aria-pressed={aims} onClick={() => setAims(!aims)}>
        {words.chooseSpot}
      </button>
    ),
  };
  const pins = (inside: ReactNode) => (
    <div className="slide-pins">
      {inside}
      {isOn &&
        shown.map((one, n) => (
          <button
            key={one.id}
            type="button"
            className={one.id === chosen ? 'pin chosen' : 'pin'}
            style={at(one.place)}
            aria-label={words.pinNumber(n + 1)}
            title={one.comments[0]?.text}
            onClick={() => choose(one.id)}
          >
            {n + 1}
          </button>
        ))}
      {isOn && here && <span className="pin new" style={at(here)} />}
      {isOn && aims && (
        <div
          className="aim"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setSpot({
              slideId: slide.id,
              x: (event.clientX - box.left) / box.width,
              y: (event.clientY - box.top) / box.height,
            });
            setAims(false);
          }}
        />
      )}
    </div>
  );
  return { places, pins };
}
