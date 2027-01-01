import { rangeName, rangeOf } from '@netrobot/api';
import type {
  ArtefactComment,
  CommentThread,
  Deck,
  SharedArtefact,
  SharedComments,
  SharedRow,
  Sheet,
} from '@netrobot/api';
import type { JSONContent } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import { type FormEvent, type ReactNode, useContext, useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { since } from './Artefacts.js';
import { brandIn, pageClass, pageStyle, SheetBrand } from './Branded.js';
import { type Places, Thread } from './Comments.js';
import { chosenRange, Grid, type Selection } from './Grid.js';
import { Icon } from './Icon.js';
import { useLive } from './live-artefact.js';
import { Pane } from './Pane.js';
import { useSlidePlaces, useWordPlaces } from './places.js';
import { cellPlaces, notedCells, Tabs } from './Sheets.js';
import { Present } from './Slides.js';
import { SlideView, Source } from './SlideView.js';
import { words } from './words.js';
import { headingsIn, writingParts } from './writing-parts.js';

/** What is shared with the one who is signed in. */
export function SharedList() {
  const { value, problem } = useLoaded<SharedRow[]>('/api/shared', 10_000);
  return (
    <section className="wide">
      <h1>{words.sharedWithMe}</h1>
      {problem && <p className="notice">{problem}</p>}
      {value?.length === 0 && (
        <p className="empty">
          <Icon name="document" /> {words.nothingShared}
        </p>
      )}
      <div className="papers">
        {value?.map((one) => (
          <a key={one.id} href={`#/shared/${one.id}`}>
            <span className="under-sheet">
              <b className="with-icon">
                <Icon name={one.kind} /> {one.name}
              </b>
              <span className="quiet">{words.changedBy(one.by, since(one.changedAt))}</span>
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}

/** One artefact, always as it is now. It can only be looked at, and commented on if allowed. */
export default function SharedPage({ id }: { id: string }) {
  const artefact = useLoaded<SharedArtefact>(`/api/shared/${id}`, 60_000);
  const comments = useLoaded<SharedComments>(`/api/shared/${id}/comments`, 60_000);
  const [isClosed, setIsClosed] = useState(false);
  useLive(`/api/shared/${id}/live`, ({ type }) => {
    setIsClosed(type === 'closed');
    if (type !== 'comments') void artefact.reload();
    if (type !== 'content') void comments.reload();
  });
  const { value, problem } = artefact;
  if (!value || isClosed) {
    return (
      <section>
        <p>{isClosed ? words.noLongerShared : (problem ?? words.loading)}</p>
        <a href="#/">{words.sharedWithMe}</a>
      </section>
    );
  }
  const shown = { artefact: value, comments: comments.value, reload: comments.reload };
  if (value.kind === 'sheet') return <SharedSheet {...shown} />;
  return value.kind === 'slides' ? <SharedSlides {...shown} /> : <SharedDocument {...shown} />;
}

interface Shown {
  artefact: SharedArtefact;
  comments: SharedComments | undefined;
  reload(): Promise<void>;
}

/** All around the page: its name, and the comments beside it. */
function Around(
  props: Shown & {
    places: Places;
    isOpen: boolean;
    setOpen(on: boolean): void;
    chosen: string | undefined;
    choose(threadId: string | undefined): void;
    actions?: ReactNode;
    children: ReactNode;
  },
) {
  const { artefact, comments, reload, places, isOpen, setOpen, chosen, choose } = props;
  const count = comments?.threads.filter(({ resolved }) => !resolved).length ?? 0;
  return (
    <section className="chat writing shared-page">
      <div className="talk">
        <header>
          <a className="button plain" href="#/" aria-label={words.sharedWithMe}>
            ‹
          </a>
          <h1 className="document-name">{artefact.name}</h1>
          <span className="quiet save-state">
            {words.changedBy(artefact.by, since(artefact.changedAt))}
          </span>
          {props.actions}
          {(artefact.access === 'comment' || count > 0) && (
            <button
              type="button"
              className="plain"
              aria-label={count > 0 ? words.commentsCount(count) : words.comments}
              title={words.comments}
              aria-pressed={isOpen}
              onClick={() => setOpen(!isOpen)}
            >
              <Icon name="comment" />
              {count > 0 && <span className="badge">{count}</span>}
            </button>
          )}
        </header>
        {props.children}
      </div>
      {isOpen && (
        <Pane title={words.comments} close={() => setOpen(false)}>
          <TheirComments {...{ artefact, comments, reload, places, chosen, choose }} />
        </Pane>
      )}
    </section>
  );
}

function TheirComments(
  props: Shown & {
    places: Places;
    chosen: string | undefined;
    choose(threadId: string | undefined): void;
  },
) {
  const { artefact, comments, reload, places, chosen, choose } = props;
  const mayWrite = artefact.access === 'comment';
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const say = async (given: object) => {
    setBusy(true);
    setProblem(undefined);
    let threadId: string | undefined;
    try {
      const path = `/api/shared/${artefact.id}/comments`;
      ({ threadId } = await call<{ threadId: string }>(path, 'POST', given));
    } catch (error) {
      setProblem((error as Error).message);
    }
    await reload();
    setBusy(false);
    return threadId;
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '') return;
    const threadId = await say({ text, place: places.next.place });
    if (threadId === undefined) return;
    choose(threadId);
    setText('');
    places.done();
  };
  const all = (comments?.threads ?? []).map((one): CommentThread => ({
    ...one,
    comments: one.comments.map((said): ArtefactComment => ({ ...said, onlyMe: false })),
  }));
  const thread = (one: CommentThread) => (
    <Thread
      key={one.id}
      artefactId={artefact.id}
      thread={one}
      name={places.nameOf(one.place, one.id)}
      isChosen={chosen === one.id}
      busy={busy}
      show={() => {
        choose(one.id);
        places.show(one);
      }}
      {...(mayWrite && {
        answer: async (text: string) => (await say({ text, threadId: one.id })) !== undefined,
      })}
    />
  );
  const done = all.filter(({ resolved }) => resolved);
  return (
    <div className="comments">
      {mayWrite && (
        <form className="new-comment" onSubmit={(event) => void add(event)}>
          <p className="about">
            {words.commentOn} <b>{places.next.shown}</b>
          </p>
          {places.choose}
          <textarea
            aria-label={words.newComment}
            placeholder={
              places.choose || places.next.place.cells ? words.newComment : words.newCommentOnWords
            }
            rows={2}
            maxLength={8000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" className="primary" disabled={busy || text.trim() === ''}>
            {words.addComment}
          </button>
          <p className="about">{words.everyoneSees}</p>
        </form>
      )}
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <ul className="threads">{all.filter(({ resolved }) => !resolved).map(thread)}</ul>
      {done.length > 0 && (
        <details className="done-threads">
          <summary>{words.doneComments(done.length)}</summary>
          <ul className="threads">{done.map(thread)}</ul>
        </details>
      )}
    </div>
  );
}

function SharedDocument(props: Shown) {
  const { artefact, comments } = props;
  const [isOpen, setOpen] = useState(false);
  const [chosen, choose] = useState<string>();
  const editor = useEditor({
    extensions: writingParts(artefact.id, 'shared'),
    injectCSS: false,
    editable: false,
    content: artefact.content as JSONContent,
    editorProps: { attributes: { class: 'paper', 'aria-label': words.documentText } },
  });
  const { content } = artefact;
  const source = useContext(Source);
  const brand = brandIn(content);
  const logo = brand?.logo && source(artefact.id, brand.logo);
  const text = JSON.stringify({ ...content, attrs: undefined });
  useEffect(() => {
    // Where the reader is, and what they selected, stays if nothing changed.
    if (JSON.stringify(editor.getJSON()) === text) return;
    editor.commands.setContent(JSON.parse(text) as JSONContent, { emitUpdate: false });
  }, [editor, text]);
  const places = useWordPlaces(editor, comments?.threads, chosen);
  const headings = headingsIn(content as JSONContent);
  return (
    <Around {...props} {...{ places, isOpen, setOpen, chosen, choose }}>
      <div className="desk">
        {headings.length > 1 && (
          <div className="contents" role="navigation" aria-label={words.contents}>
            {headings.map(({ text, level, at }) => (
              <button
                key={at}
                type="button"
                className={`plain level-${level}`}
                onClick={() =>
                  editor.view.dom.children[at]?.scrollIntoView({
                    ...{ block: 'start', behavior: 'smooth' },
                  })
                }
              >
                {text}
              </button>
            ))}
          </div>
        )}
        <SheetBrand value={brand}>
          <EditorContent
            editor={editor}
            className={`paper-holder ${pageClass(brand)}`}
            style={pageStyle(brand, logo)}
            onClick={(event) => {
              const on = (event.target as Element).closest('[data-thread]');
              if (!on || !editor.state.selection.empty) return;
              choose(on.getAttribute('data-thread')!);
              setOpen(true);
            }}
          />
        </SheetBrand>
      </div>
    </Around>
  );
}

function SharedSlides(props: Shown) {
  const { artefact, comments } = props;
  const deck = artefact.content as Deck;
  const { slides } = deck;
  const [isOpen, setOpen] = useState(false);
  const [thread, setThread] = useState<string>();
  const [chosen, setChosen] = useState(slides[0]!.id);
  const [presents, setPresents] = useState(false);
  const at = Math.max(
    0,
    slides.findIndex(({ id }) => id === chosen),
  );
  const slide = slides[at]!;
  const { places, pins } = useSlidePlaces({
    ...{ slides, slide, open: setChosen, all: comments?.threads, chosen: thread },
    choose: setThread,
    isOn: isOpen,
  });
  return (
    <Around
      {...props}
      {...{ places, isOpen, setOpen, chosen: thread, choose: setThread }}
      actions={
        <button type="button" onClick={() => setPresents(true)} title={words.presentNote}>
          <Icon name="play" /> <span className="wide-only">{words.present}</span>
        </button>
      }
    >
      <div className="slide-desk">
        <ol className="slide-list" aria-label={words.slides}>
          {slides.map((one, n) => (
            <li key={one.id}>
              <button
                type="button"
                className="plain"
                aria-label={words.openSlide(n + 1)}
                aria-current={n === at ? 'true' : undefined}
                onClick={() => setChosen(one.id)}
              >
                <span>{n + 1}</span>
                <SlideView artefactId={artefact.id} deck={deck} slide={one} />
              </button>
            </li>
          ))}
        </ol>
        <div className="slide-main" key={slide.id}>
          {pins(<SlideView artefactId={artefact.id} deck={deck} slide={slide} />)}
          <p className="quiet slide-note">{words.slideNumber(at + 1, slides.length)}</p>
        </div>
      </div>
      {presents && (
        <Present id={artefact.id} deck={deck} start={at} end={() => setPresents(false)} />
      )}
    </Around>
  );
}

const first: Selection = { anchor: { row: 1, column: 1 }, end: { row: 1, column: 1 } };

/** What the cells show. How it was calculated is not sent here. */
function SharedSheet(props: Shown) {
  const { artefact, comments } = props;
  const { tabs } = artefact.content as Sheet;
  const [isOpen, setOpen] = useState(false);
  const [chosen, choose] = useState<string>();
  const [tabId, setTabId] = useState(tabs[0]!.id);
  const [selection, setSelection] = useState(first);
  const tab = tabs.find(({ id }) => id === tabId) ?? tabs[0]!;
  const places = cellPlaces({
    ...{ tabs, tab, range: rangeName(chosenRange(tab, selection)) },
    show: (tabId, cells) => {
      const range = rangeOf(cells);
      if (!range) return;
      setTabId(tabId);
      setSelection({
        anchor: { row: range.top, column: range.left },
        end: { row: range.bottom, column: range.right },
      });
    },
  });
  const noted = isOpen ? notedCells(comments?.threads, tab, chosen, choose) : [];
  return (
    <Around {...props} {...{ places, isOpen, setOpen, chosen, choose }}>
      <div className="sheet-desk" role="group" aria-label={words.sheetCells}>
        <SheetBrand value={brandIn(artefact.content)}>
          <Grid tab={tab} selection={selection} select={setSelection} marked={noted} />
        </SheetBrand>
        <div className="sheet-foot">
          <Tabs tabs={tabs} open={tab.id} choose={setTabId} />
        </div>
      </div>
    </Around>
  );
}
