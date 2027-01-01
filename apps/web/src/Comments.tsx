import { columnName } from '@netrobot/api';
import type {
  AppState,
  ArtefactAccess,
  ArtefactComment,
  ArtefactComments,
  ArtefactEdit,
  CommentPlace,
  CommentThread,
  Deck,
  Slide,
} from '@netrobot/api';
import { type FormEvent, useContext, useEffect, useRef, useState } from 'react';
import { call, useLoaded } from './api.js';
import { since } from './Artefacts.js';
import { MainId } from './Avatar.js';
import { Icon } from './Icon.js';
import { SlideView } from './SlideView.js';
import { words } from './words.js';

/** What the editor knows about the places of comments. */
export interface Places {
  /** Where a new comment would go, and how that is called on the screen. */
  next: { place: CommentPlace; shown: string };
  /** How the place of a comment is called, if it still is there. */
  nameOf(place: CommentPlace, threadId: string): string | undefined;
  /** Brings it in sight. */
  show(thread: CommentThread): void;
  /** The comment is written, so nothing needs to stay chosen for it. */
  done(): void;
  /** More buttons to choose a place with. */
  choose?: React.ReactNode;
}

/** The comments of an artefact, asked for more often while they are looked at. */
export function useComments(artefactId: string, isOpen: boolean) {
  const [works, setWorks] = useState(false);
  const loaded = useLoaded<ArtefactComments>(
    `/api/artefacts/${artefactId}/comments`,
    works ? 1500 : isOpen ? 4000 : 20_000,
  );
  const isWorking = loaded.value?.working !== undefined;
  useEffect(() => setWorks(isWorking), [isWorking]);
  return loaded;
}

export const openIn = (comments: ArtefactComments | undefined) =>
  comments?.threads.filter(({ resolved }) => !resolved) ?? [];

const offersOf = ({ comments }: CommentThread) => comments.filter(({ state }) => state === 'open');

/** What would change in a sheet, cell by cell. */
function CellEdits({ changes, was }: Extract<ArtefactEdit, { changes: unknown }>) {
  return (
    <ul className="edit cell-edits">
      {changes.flatMap((change, at) => {
        switch (change.do) {
          case 'enter':
            return Object.entries(change.cells).map(([name, next]) => {
              const before = was[`${change.tabId}/${name}`];
              if ((before ?? '') === next) return null;
              return (
                <li key={`${at}/${name}`}>
                  <b>{name}</b> {before && <del>{before}</del>} {next && <ins>{next}</ins>}
                </li>
              );
            });
          case 'chart':
            return [<li key={at}>{words.cellEdits.chart}</li>];
          case 'sort':
          case 'merge':
          case 'unmerge':
            return [
              <li key={at}>
                <b>{change.cells}</b> {words.cellEdits[change.do]}
              </li>,
            ];
          case 'add-tab':
            return [<li key={at}>{words.cellEdits.addTab(change.name)}</li>];
          case 'rename-tab':
            return [<li key={at}>{words.cellEdits.renameTab(change.name)}</li>];
          case 'look':
          case 'lines':
            return [
              <li key={at}>
                <b>{change.cells}</b> {words.cellLook}
              </li>,
            ];
          case 'insert':
          case 'delete': {
            const { what, count } = change;
            const place = what === 'rows' ? String(change.at) : columnName(change.at);
            const say = change.do === 'insert' ? words.rowsCome : words.rowsGo;
            return [<li key={at}>{say(what, count, place)}</li>];
          }
          default:
            return [];
        }
      })}
    </ul>
  );
}

/** What an agent would change: how it is now, and how it would be. */
function Edit({ artefactId, edit, deck }: { artefactId: string; edit: ArtefactEdit; deck?: Deck }) {
  if ('old' in edit) {
    return (
      <div className="edit">
        <del>{edit.old}</del>
        {edit.new !== '' && <ins>{edit.new}</ins>}
      </div>
    );
  }
  if ('changes' in edit) return <CellEdits {...edit} />;
  const slide = (label: string, one: Slide) => (
    <figure>
      <figcaption className="about">{label}</figcaption>
      <SlideView artefactId={artefactId} deck={deck ?? { theme: 'plain' }} slide={one} />
    </figure>
  );
  const notes = edit.do === 'replace' && edit.slide.notes !== edit.was.notes && edit.slide.notes;
  return (
    <div className="edit slides-edit">
      {edit.do !== 'add' &&
        slide(edit.do === 'remove' ? words.slideGoes : words.slideNow, edit.was)}
      {edit.do !== 'remove' &&
        slide(edit.do === 'add' ? words.slideNew : words.slideThen, edit.slide)}
      {notes && (
        <p className="about">
          {words.notes}: {notes}
        </p>
      )}
    </div>
  );
}

export function Comments(props: {
  artefactId: string;
  comments: ArtefactComments | undefined;
  reload(): Promise<void>;
  places: Places;
  deck?: Deck;
  /** The comment that was pressed on the page. */
  chosen: string | undefined;
  choose(threadId: string | undefined): void;
  /** Saves what was written, makes the change on the server and shows it. */
  change(work: () => Promise<unknown>): Promise<void>;
  held: boolean;
  /** Whether anyone else can open it, and so see comments. */
  isShared: boolean;
}) {
  const { artefactId, comments, reload, places, deck, chosen, choose, change, held } = props;
  const { isShared } = props;
  const [onlyMe, setOnlyMe] = useState(false);
  const path = `/api/artefacts/${artefactId}/comments`;
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** Those that are not to be sent. */
  const [left, setLeft] = useState<string[]>([]);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (chosen) list.current?.querySelector('[data-chosen]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    let isDone = true;
    try {
      await work();
    } catch (error) {
      isDone = false;
      setProblem((error as Error).message);
    }
    await reload();
    setBusy(false);
    return isDone;
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '') return;
    const isDone = await run(async () => {
      const { threadId } = await call<{ threadId: string }>(path, 'POST', {
        text,
        place: places.next.place,
        ...(isShared && { onlyMe }),
      });
      choose(threadId);
    });
    if (!isDone) return;
    setText('');
    places.done();
  };
  const decide = (commentIds: string[], accept: boolean) =>
    run(async () => {
      let missed = 0;
      const ask = async () => {
        ({ missed } = await call<{ missed: number }>(`${path}/decide`, 'POST', {
          commentIds,
          accept,
        }));
      };
      await (accept ? change(ask) : ask());
      if (missed > 0) throw new Error(words.changesMissed(missed));
    });

  const open = openIn(comments);
  const done = comments?.threads.filter(({ resolved }) => resolved) ?? [];
  const offers = open.flatMap(offersOf);
  const sent = open.filter(({ id }) => !left.includes(id));
  const thread = (one: CommentThread) => (
    <Thread
      key={one.id}
      artefactId={artefactId}
      thread={one}
      name={places.nameOf(one.place, one.id)}
      {...(deck && { deck })}
      isChosen={chosen === one.id}
      works={comments?.working?.threadIds.includes(one.id) ?? false}
      busy={busy}
      held={held}
      isSent={!left.includes(one.id)}
      setSent={(on) =>
        setLeft((now) => (on ? now.filter((id) => id !== one.id) : [...now, one.id]))
      }
      show={() => {
        choose(one.id);
        places.show(one);
      }}
      answer={(text, onlyMe) =>
        run(() => call(path, 'POST', { text, threadId: one.id, ...(isShared && { onlyMe }) }))
      }
      {...(isShared && {
        setOnlyMe: (id: string, onlyMe: boolean) =>
          void run(() => call(`${path}/${id}/seen`, 'PUT', { onlyMe })),
      })}
      decide={(ids, accept) => void decide(ids, accept)}
      resolve={(resolved) => void run(() => call(`${path}/${one.id}`, 'PATCH', { resolved }))}
      remove={() => {
        if (confirm(words.confirmDeleteComment)) {
          void run(() => call(`${path}/${one.id}`, 'DELETE'));
        }
      }}
    />
  );
  const failed = problem ?? comments?.problem;
  return (
    <div className="comments">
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
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void add(event);
          }}
        />
        {isShared && <OnlyMe value={onlyMe} set={setOnlyMe} />}
        <button type="submit" className="primary" disabled={busy || text.trim() === ''}>
          {words.addComment}
        </button>
      </form>
      {failed && (
        <p className="notice" role="alert">
          {failed}
        </p>
      )}
      {offers.length > 1 && (
        <p className="all-offers">
          <button
            type="button"
            disabled={busy || held}
            onClick={() =>
              void decide(
                offers.map(({ id }) => id),
                true,
              )
            }
          >
            {words.acceptAll(offers.length)}
          </button>
        </p>
      )}
      {comments && open.length === 0 && <p className="quiet">{words.noComments}</p>}
      <ul className="threads" ref={list}>
        {open.map(thread)}
      </ul>
      {done.length > 0 && (
        <details className="done-threads">
          <summary>{words.doneComments(done.length)}</summary>
          <ul className="threads">{done.map(thread)}</ul>
        </details>
      )}
      {open.length > 0 && (
        <Send
          count={sent.length}
          working={comments?.working?.agent}
          send={(agentId, note) =>
            run(() =>
              call(`${path}/send`, 'POST', {
                threadIds: sent.map(({ id }) => id),
                agentId,
                ...(note.trim() && { note }),
              }),
            )
          }
        />
      )}
    </div>
  );
}

/** What was said at one place. Without a way to do something, there is no button for it. */
export function Thread(props: {
  artefactId: string;
  thread: CommentThread;
  name: string | undefined;
  deck?: Deck;
  isChosen: boolean;
  works?: boolean;
  busy: boolean;
  held?: boolean;
  isSent?: boolean;
  setSent?(on: boolean): void;
  show(): void;
  answer?(text: string, onlyMe: boolean): Promise<boolean>;
  decide?(ids: string[], accept: boolean): void;
  resolve?(on: boolean): void;
  remove?(): void;
  /** Lets others see one comment, or no longer. Only if the artefact is shared. */
  setOnlyMe?(commentId: string, onlyMe: boolean): void;
}) {
  const { artefactId, thread, name, deck, isChosen, works, busy, held = false, isSent } = props;
  const { setSent, resolve, decide, setOnlyMe } = props;
  const [text, setText] = useState<string>();
  const [onlyMe, setOnly] = useState(thread.comments.every((one) => one.onlyMe));
  const answer = async (event: FormEvent) => {
    event.preventDefault();
    if (text?.trim() && (await props.answer!(text, onlyMe))) setText(undefined);
  };
  const shown = name ?? (thread.place.quote || undefined) ?? words.goneSlide;
  return (
    <li
      className={thread.resolved ? 'thread is-done' : 'thread'}
      {...(isChosen && { 'data-chosen': '' })}
    >
      <header>
        {!thread.resolved && setSent && (
          <input
            type="checkbox"
            aria-label={words.sendThisComment}
            title={words.sendThisComment}
            checked={isSent}
            onChange={(event) => setSent(event.target.checked)}
          />
        )}
        <button type="button" className="plain place" disabled={!name} onClick={props.show}>
          {shown}
        </button>
        {resolve && (
          <button
            type="button"
            className="plain"
            aria-label={thread.resolved ? words.reopenComment : words.resolveComment}
            title={thread.resolved ? words.reopenComment : words.resolveComment}
            disabled={busy}
            onClick={() => resolve(!thread.resolved)}
          >
            <Icon name={thread.resolved ? 'again' : 'tick'} />
          </button>
        )}
        {props.remove && (
          <button
            type="button"
            className="plain"
            aria-label={words.deleteComment}
            title={words.deleteComment}
            disabled={busy}
            onClick={props.remove}
          >
            <Icon name="trash" />
          </button>
        )}
      </header>
      {!name && <p className="about">{words.placeChanged}</p>}
      {thread.comments.map((one) => (
        <Said
          key={one.id}
          artefactId={artefactId}
          comment={one}
          {...(deck && { deck })}
          disabled={busy || held}
          {...(decide && { decide: (accept: boolean) => decide([one.id], accept) })}
          {...(setOnlyMe &&
            one.from !== 'person' && {
              setOnlyMe: (onlyMe: boolean) => setOnlyMe(one.id, onlyMe),
            })}
        />
      ))}
      {works && <p className="quiet working">{words.agentReads}</p>}
      {!props.answer ? null : text === undefined ? (
        <button type="button" className="plain answer" onClick={() => setText('')}>
          {words.answerComment}
        </button>
      ) : (
        <form onSubmit={(event) => void answer(event)}>
          <textarea
            autoFocus
            aria-label={words.answerComment}
            rows={2}
            maxLength={8000}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void answer(event);
              if (event.key !== 'Escape') return;
              event.preventDefault();
              setText(undefined);
            }}
          />
          {setOnlyMe && <OnlyMe value={onlyMe} set={setOnly} />}
          <button type="submit" disabled={busy || text.trim() === ''}>
            {words.answerComment}
          </button>
        </form>
      )}
    </li>
  );
}

function Said(props: {
  artefactId: string;
  comment: ArtefactComment;
  deck?: Deck;
  disabled: boolean;
  decide?(accept: boolean): void;
  setOnlyMe?(onlyMe: boolean): void;
}) {
  const { artefactId, comment, deck, disabled, decide, setOnlyMe } = props;
  const { by, at, text, edits, state, onlyMe } = comment;
  return (
    <div className={`said-there from-${comment.from}`}>
      <p className="about">
        <b>{comment.from === 'you' ? words.you : by}</b> {since(at)}
        {setOnlyMe && (
          <button
            type="button"
            className="plain who-sees"
            title={onlyMe ? words.showToEveryone : words.showOnlyMe}
            disabled={disabled}
            onClick={() => setOnlyMe(!onlyMe)}
          >
            {onlyMe ? words.onlyMe : words.everyone}
          </button>
        )}
      </p>
      <p className="as-is">{text}</p>
      {state === 'open' &&
        edits?.map((edit, n) => (
          <Edit key={n} artefactId={artefactId} edit={edit} {...(deck && { deck })} />
        ))}
      {state === 'open' && decide && (
        <p className="choice">
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() => decide(true)}
          >
            {words.accept}
          </button>
          <button type="button" disabled={disabled} onClick={() => decide(false)}>
            {words.rejectChange}
          </button>
        </p>
      )}
      {(state === 'accepted' || state === 'rejected') && (
        <p className="about">{words.offerStates[state]}</p>
      )}
    </div>
  );
}

const OnlyMe = ({ value, set }: { value: boolean; set(on: boolean): void }) => (
  <label className="check">
    <input type="checkbox" checked={value} onChange={(event) => set(event.target.checked)} />
    {words.onlyMeSees}
  </label>
);

/** Gives the chosen comments to Netro, or to another agent that may change artefacts. */
function Send(props: {
  count: number;
  working: string | undefined;
  send(agentId: string, note: string): Promise<boolean>;
}) {
  const { count, working, send } = props;
  const mainId = useContext(MainId);
  const agents = useLoaded<AppState>('/api/state').value?.agents;
  const access = useLoaded<ArtefactAccess>('/api/artefacts/access').value;
  const [chosen, setChosen] = useState<string>();
  const [note, setNote] = useState('');
  const able = agents?.filter(({ id }) => access?.[id] === 'write') ?? [];
  const agent = able.find(({ id }) => id === (chosen ?? mainId)) ?? able[0];
  if (working) {
    return (
      <div className="send-comments" role="status">
        <p className="quiet working">{words.agentWorks(working)}</p>
      </div>
    );
  }
  if (agents && access && !agent) return <p className="quiet">{words.noAgentWrites}</p>;
  return (
    <form
      className="send-comments"
      onSubmit={(event) => {
        event.preventDefault();
        if (agent) void send(agent.id, note).then((isDone) => isDone && setNote(''));
      }}
    >
      <input
        aria-label={words.noteForAll}
        placeholder={words.noteForAll}
        maxLength={8000}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {able.length > 1 && (
        <select
          aria-label={words.whichAgent}
          value={agent?.id}
          onChange={(event) => setChosen(event.target.value)}
        >
          {able.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      )}
      <button type="submit" className="primary" disabled={!agent || count === 0}>
        {words.sendComments(count, agent?.name ?? '')}
      </button>
    </form>
  );
}
