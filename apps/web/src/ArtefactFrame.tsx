import type {
  Artefact,
  ArtefactContent,
  ArtefactIdea,
  ArtefactRow,
  ArtefactShares,
  ArtefactVersion,
  Brand,
  Deck,
  UsedBrand,
} from '@netrobot/api';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { call, saveFile, useLoaded } from './api.js';
import { since } from './Artefacts.js';
import { brandIn } from './Branded.js';
import { Comments, openIn, type Places, useComments } from './Comments.js';
import { Drop } from './Drop.js';
import { Icon } from './Icon.js';
import { useLive } from './live-artefact.js';
import { Pane } from './Pane.js';
import { type PickedNumbers, PickNumbers } from './PickNumbers.js';
import { SendFile } from './SendFile.js';
import { Share } from './Share.js';
import { words } from './words.js';

type State = 'saved' | 'typing' | 'saving' | 'failed' | 'behind';
type Said = { from: 'person' | 'agent'; text: string };
/** How long after the last letter it is saved. */
const pause = 900;
/** Those who look on see what is written at least this often. */
const longestPause = 2500;

/** What the editor of each kind does for the frame around it. It stays the same one all the time. */
export interface Page {
  read(): ArtefactContent;
  /** Shows something else, and marks which of its parts are new. */
  show(content: ArtefactContent, marks?: number[]): void;
  /** Lets nobody change it for a while. */
  hold(on: boolean): void;
  /** Brings the first part that is marked in sight. */
  toMarks(): void;
}

/** Keeps the server and the screen the same, whoever writes. */
function useSaving(first: Artefact, page: Page, held: boolean) {
  const { id } = first;
  const [row, setRow] = useState<ArtefactRow>(first);
  const [state, setState] = useState<State>('saved');
  const [problem, setProblem] = useState<string>();
  const now = useRef({ revision: first.revision, dirty: false, name: first.name, held });
  const since = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    now.current.held = held;
  }, [held]);

  const take = useCallback((next: ArtefactRow) => {
    now.current.revision = next.revision;
    setRow(next);
  }, []);

  /** Shows what is new in it, unless something was typed while it came. */
  const freshen = useCallback(async () => {
    const next = await call<Artefact>(`/api/artefacts/${id}`);
    const { dirty, held, revision } = now.current;
    if (dirty || held || next.revision < revision) return;
    now.current.name = next.name;
    take(next);
    setState('saved');
    page.show(next.content);
  }, [page, id, take]);

  /** Saves what was written since, after any save under way. Says whether all of it is kept. */
  const save = useCallback(
    (over = false): Promise<boolean> => {
      clearTimeout(timer.current);
      const work = queue.current.then(async () => {
        if (!now.current.dirty) return true;
        now.current.dirty = false;
        setState('saving');
        try {
          if (over) take(await call<Artefact>(`/api/artefacts/${id}`));
          const path = `/api/artefacts/${id}`;
          const kept = await call<ArtefactRow & { refreshed: boolean }>(path, 'PUT', {
            revision: now.current.revision,
            content: page.read(),
            ...(now.current.name.trim() && { name: now.current.name }),
          });
          take(kept);
          setProblem(undefined);
          setState(now.current.dirty ? 'typing' : 'saved');
          // A sheet that it shows has new numbers.
          if (kept.refreshed) void freshen().catch(() => undefined);
          return true;
        } catch (error) {
          now.current.dirty = true;
          const there = await call<Artefact>(`/api/artefacts/${id}`).catch(() => undefined);
          const isBehind = there !== undefined && there.revision !== now.current.revision;
          setState(isBehind ? 'behind' : 'failed');
          setProblem(isBehind ? words.changedMeanwhile(there.changedBy) : (error as Error).message);
          return false;
        }
      });
      queue.current = work;
      return work;
    },
    [page, id, take, freshen],
  );

  const changed = useCallback(
    (name?: string) => {
      if (!now.current.dirty) since.current = Date.now();
      now.current.dirty = true;
      if (name !== undefined) now.current.name = name;
      setState((state) => (state === 'behind' ? state : 'typing'));
      clearTimeout(timer.current);
      const left = since.current + longestPause - Date.now();
      timer.current = setTimeout(() => void save(), Math.max(0, Math.min(pause, left)));
    },
    [save],
  );

  /** Shows what the server has, and forgets what was not saved. */
  const load = useCallback(async () => {
    const next = await call<Artefact>(`/api/artefacts/${id}`);
    now.current.dirty = false;
    now.current.name = next.name;
    take(next);
    setState('saved');
    setProblem(undefined);
    page.show(next.content);
  }, [page, id, take]);

  /** Shows what others wrote in it while it is open. */
  const look = useCallback(() => {
    const { dirty, held, revision } = now.current;
    if (dirty || held || document.hidden) return;
    void call<{ revision: number }>(`/api/artefacts/${id}/revision`)
      .then((there) => {
        const { dirty, held } = now.current;
        if (there.revision === revision || revision !== now.current.revision) return;
        if (!dirty && !held) void freshen().catch(() => undefined);
      })
      .catch(() => undefined);
  }, [id, freshen]);
  useEffect(() => {
    const timer = setInterval(look, 10_000);
    return () => clearInterval(timer);
  }, [look]);

  // Nothing typed is lost when another screen is opened or the window is closed.
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (!now.current.dirty) return;
      void save();
      event.preventDefault();
    };
    addEventListener('beforeunload', leave);
    return () => {
      removeEventListener('beforeunload', leave);
      void save();
    };
  }, [save]);

  return { row, state, problem, save, changed, load, look };
}

/** All around an editor: saving, versions, Netro and what is asked of the person. */
export function useFrame(first: Artefact, page: Page) {
  const { id } = first;
  const [pane, setPane] = useState<
    'ask' | 'versions' | 'comments' | 'share' | 'send' | 'numbers'
  >();
  const [idea, setIdea] = useState<{ before: ArtefactContent; count: number }>();
  const [old, setOld] = useState<ArtefactVersion>();
  const [failed, setFailed] = useState<string>();
  const [thread, setThread] = useState<string>();
  const comments = useComments(id, pane === 'comments');
  const held = idea !== undefined || old !== undefined;
  const saving = useSaving(first, page, held);
  const { save, load, changed } = saving;
  const shares = useLoaded<ArtefactShares>(`/api/artefacts/${id}/shares`);
  const [here, setHere] = useState<string[]>([]);
  useLive(`/api/artefacts/${id}/live`, (event) => {
    if (event.type === 'here') setHere(event.names);
    // Someone who opens it has accepted the invitation.
    if (event.type === 'content') saving.look();
    if (event.type === 'comments') void comments.reload();
    if (event.type === 'shares' || event.type === 'here') void shares.reload();
  });

  const attempt = async (work: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await work();
    } catch (error) {
      setFailed((error as Error).message);
    }
  };
  const propose = (given: ArtefactIdea) => {
    if (!given.content) return;
    const before = page.read();
    page.show(given.content, given.changed);
    page.hold(true);
    setIdea({ before, count: given.changed.length });
    requestAnimationFrame(() => page.toMarks());
  };
  const decide = (yes: boolean) => {
    if (!idea) return;
    page.show(yes ? page.read() : idea.before);
    page.hold(false);
    setIdea(undefined);
    if (yes) changed();
  };
  const look = (version: ArtefactVersion | undefined) =>
    void attempt(async () => {
      if (!version) await load();
      else {
        if (!old && !(await save())) return;
        page.show(await call<ArtefactContent>(`/api/artefacts/${id}/versions/${version.version}`));
      }
      page.hold(version !== undefined);
      setOld(version);
    });
  const goBack = () =>
    void attempt(async () => {
      await call(`/api/artefacts/${id}/versions/${old!.version}/restore`, 'POST');
      await load();
      page.hold(false);
      setOld(undefined);
    });
  const openPane = (next: typeof pane) => {
    if (old) look(undefined);
    if (idea) decide(false);
    setPane(next === pane ? undefined : next);
  };
  /** Something that changes it on the server, which is then shown. */
  const changeThere = async (work: () => Promise<unknown>) => {
    if (!(await save())) throw new Error(words.saveStates.failed);
    page.hold(true);
    try {
      await work();
      await load();
    } finally {
      page.hold(false);
    }
  };
  /** Opens a comment that was pressed on the page. */
  const openThread = (threadId: string) => {
    setThread(threadId);
    if (pane !== 'comments') openPane('comments');
  };
  return {
    ...saving,
    comments,
    shares,
    here,
    thread,
    setThread,
    openThread,
    changeThere,
    first,
    page,
    pane,
    idea,
    old,
    failed,
    held,
    attempt,
    propose,
    decide,
    look,
    goBack,
    openPane,
  };
}

export function Frame(props: {
  frame: ReturnType<typeof useFrame>;
  tools: ReactNode;
  /** What the person has selected, for Netro, and how it is called on the screen. */
  selection: { text: string; shown: string } | undefined;
  /** Where comments can be. */
  places: Places;
  /** Puts cells of a sheet in it. */
  putNumbers?: (numbers: PickedNumbers) => void;
  /** More buttons, before the one for Netro. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { frame, selection } = props;
  const { first, page, row, state, problem, failed, held, pane, idea, old } = frame;
  const { save, changed, load, attempt, propose, decide, look, goBack, openPane } = frame;
  const { comments, thread, setThread, changeThere, shares, here } = frame;
  const sharedWith = shares.value?.with ?? [];
  const openCount = openIn(comments.value).length;
  const { id, kind } = first;
  const [name, setName] = useState(first.name);
  const [showsLeftOut, setShowsLeftOut] = useState(first.revision === 1);
  // What was given another name elsewhere is shown so here.
  const [shownName, setShownName] = useState(row.name);
  if (shownName !== row.name) {
    setShownName(row.name);
    if (state === 'saved') setName(row.name);
  }
  const saveFirst = (then: () => void) => void save().then((isKept) => isKept && then());
  const [making, setMaking] = useState(false);
  const download = (what: string) =>
    saveFirst(() => {
      setMaking(true);
      void attempt(() => saveFile(`/api/artefacts/${id}/${what}`)).then(() => setMaking(false));
    });

  return (
    <section className="chat writing">
      <div className="talk">
        <header>
          <a className="button plain" href="#/artefacts" aria-label={words.artefacts}>
            ‹
          </a>
          <input
            className="document-name"
            aria-label={words.documentName}
            maxLength={200}
            value={name}
            disabled={held}
            onChange={(event) => {
              setName(event.target.value);
              changed(event.target.value);
            }}
            onBlur={() => name.trim() === '' && setName(row.name)}
          />
          <span className="quiet save-state" role="status">
            {making ? words.makingFile : words.saveStates[state]}
          </span>
          <button
            type="button"
            className="plain"
            aria-label={words.artefactVersions}
            title={words.artefactVersions}
            aria-pressed={pane === 'versions'}
            onClick={() => openPane('versions')}
          >
            <Icon name="history" />
          </button>
          <Download
            kind={kind}
            disabled={held || making}
            download={download}
            send={() => openPane('send')}
          />
          <More
            row={row}
            hasOriginal={first.hasOriginal}
            attempt={attempt}
            saveFirst={saveFirst}
            download={download}
            brand={brandIn(page.read())}
            change={changeThere}
            held={held}
          />
          <button
            type="button"
            className="plain"
            aria-label={openCount > 0 ? words.commentsCount(openCount) : words.comments}
            title={words.comments}
            aria-pressed={pane === 'comments'}
            onClick={() => openPane('comments')}
          >
            <Icon name="comment" />
            {openCount > 0 && <span className="badge">{openCount}</span>}
          </button>
          {props.actions}
          <button
            type="button"
            className="plain"
            aria-label={words.shareIt}
            title={
              sharedWith.length === 0
                ? words.shareIt
                : words.sharedWith(
                    sharedWith.map(({ name }) => name),
                    shares.value!.paused,
                  )
            }
            aria-pressed={pane === 'share'}
            onClick={() => openPane('share')}
          >
            <Icon name="share" />
            {sharedWith.length > 0 && <span className="badge">{sharedWith.length}</span>}
          </button>
          {here.length > 0 && (
            <span className="here" role="status" title={words.haveItOpen(here)}>
              <i className="new-dot" /> <span className="wide-only">{here.join(', ')}</span>
            </span>
          )}
          <button type="button" aria-pressed={pane === 'ask'} onClick={() => openPane('ask')}>
            {words.askNetro}
          </button>
        </header>
        {props.tools}
        {(failed ?? problem) && (
          <p className="notice" role="alert">
            {failed ?? problem}{' '}
            {state === 'behind' && (
              <>
                <button type="button" onClick={() => void attempt(load)}>
                  {words.useTheirs}
                </button>{' '}
                <button type="button" onClick={() => void save(true)}>
                  {words.keepMine}
                </button>
              </>
            )}
            {state === 'failed' && (
              <button type="button" onClick={() => void save()}>
                {words.retry}
              </button>
            )}
          </p>
        )}
        {row.isTemplate && (
          <p className="notice template-note">
            <b>{words.isTemplate}</b> {words.isTemplateNote}{' '}
            <a href={`#/artefacts/from/${id}`}>{words.useTemplate}</a>
          </p>
        )}
        {first.leftOut && showsLeftOut && (
          <div className="notice left-out">
            <p>{words.leftOut}</p>
            <ul>
              {first.leftOut.map((what) => (
                <li key={what}>{what}</li>
              ))}
            </ul>
            <button type="button" onClick={() => setShowsLeftOut(false)}>
              {words.gotIt}
            </button>
          </div>
        )}
        {idea && (
          <p className="notice decide" role="status">
            <span>{words.netroChanged(idea.count, kind)}</span>
            <button type="button" className="primary" onClick={() => decide(true)}>
              {words.accept}
            </button>
            <button type="button" onClick={() => decide(false)}>
              {words.undo}
            </button>
          </p>
        )}
        {old && (
          <p className="notice decide" role="status">
            <span>{words.lookingAt(old.by, since(old.at))}</span>
            <button type="button" className="primary" onClick={goBack}>
              {words.goBackToVersion}
            </button>
            <button type="button" onClick={() => look(undefined)}>
              {words.backToNow}
            </button>
          </p>
        )}
        {props.children}
      </div>
      {pane === 'ask' && (
        <Pane title={words.askNetro} close={() => openPane(undefined)}>
          <Ask
            id={id}
            kind={kind}
            page={page}
            selection={selection}
            save={save}
            propose={propose}
            waits={idea !== undefined}
          />
        </Pane>
      )}
      {pane === 'comments' && (
        <Pane title={words.comments} close={() => openPane(undefined)}>
          <Comments
            artefactId={id}
            comments={comments.value}
            reload={comments.reload}
            places={props.places}
            {...(kind === 'slides' && { deck: page.read() as Deck })}
            chosen={thread}
            choose={setThread}
            change={changeThere}
            held={held}
            isShared={sharedWith.length > 0}
          />
        </Pane>
      )}
      {pane === 'share' && (
        <Pane title={words.shareIt} close={() => openPane(undefined)}>
          <Share artefactId={id} shares={shares.value} reload={shares.reload} here={here} />
        </Pane>
      )}
      {pane === 'numbers' && props.putNumbers && (
        <Pane title={words.sheetNumbers} close={() => openPane(undefined)}>
          <PickNumbers
            pick={(numbers) => {
              props.putNumbers!(numbers);
              openPane(undefined);
              // The server fills in what they show.
              void save();
            }}
          />
        </Pane>
      )}
      {pane === 'send' && (
        <Pane title={words.sendByMail} close={() => openPane(undefined)}>
          <SendFile row={row} save={save} share={() => openPane('share')} />
        </Pane>
      )}
      {pane === 'versions' && (
        <Pane title={words.artefactVersions} close={() => openPane(undefined)}>
          <Versions key={row.revision} id={id} shown={old?.version} look={look} />
        </Pane>
      )}
    </section>
  );
}

function Download(props: {
  kind: ArtefactRow['kind'];
  disabled: boolean;
  /** With what the address of the file ends in. */
  download(what: string): void;
  send(): void;
}) {
  const { kind, disabled, download, send } = props;
  const files: [string, string][] =
    kind === 'sheet'
      ? [
          [words.ownFile.sheet, ''],
          [words.pdfOn.a4, '?as=pdf'],
          [words.pdfOn.letter, '?as=pdf&paper=letter'],
          [words.csvFile, '?as=csv'],
        ]
      : kind === 'slides'
        ? [
            [words.ownFile.slides, ''],
            [words.pdfFile, '?as=pdf'],
            [words.pdfNotes.a4, '?as=pdf&notes=true'],
            [words.pdfNotes.letter, '?as=pdf&notes=true&paper=letter'],
            [words.slidePictures, '?as=png'],
          ]
        : [
            [words.ownFile.document, ''],
            [words.pdfOn.a4, '?as=pdf'],
            [words.pdfOn.letter, '?as=pdf&paper=letter'],
          ];
  return (
    <Drop icon="download" label={words.downloadIt} compact closes>
      {files.map(([label, query]) => (
        <button
          key={query}
          type="button"
          className="plain"
          disabled={disabled}
          onClick={() => download(`file${query}`)}
        >
          <Icon name="download" /> {label}
        </button>
      ))}
      <button type="button" className="plain" disabled={disabled} onClick={send}>
        <Icon name="mail" /> {words.sendByMail}
      </button>
    </Drop>
  );
}

function More(props: {
  row: ArtefactRow;
  hasOriginal: boolean;
  attempt(work: () => Promise<unknown>): Promise<void>;
  saveFirst(then: () => void): void;
  download(what: 'original'): void;
  brand: UsedBrand | undefined;
  change(work: () => Promise<unknown>): Promise<void>;
  held: boolean;
}) {
  const { row, hasOriginal, attempt, saveFirst, download, brand, change, held } = props;
  const brands = useLoaded<Brand[]>('/api/brands');
  const { value, reload } = useLoaded<ArtefactRow[]>('/api/artefacts');
  const [folder, setFolder] = useState(row.folder);
  const folders = [...new Set((value ?? []).map((one) => one.folder).filter(Boolean))];
  const sort = (event: FormEvent) => {
    event.preventDefault();
    void attempt(() => call(`/api/artefacts/${row.id}/folder`, 'PUT', { folder }));
  };
  return (
    <Drop
      icon="dots"
      label={words.moreActions}
      compact
      onOpen={() => void Promise.all([reload(), brands.reload()])}
    >
      <form className="folder-form" onSubmit={sort}>
        <label>
          {words.inFolder}
          <input
            list="artefact-folders"
            maxLength={60}
            placeholder={words.noFolder}
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
          />
        </label>
        <datalist id="artefact-folders">
          {folders.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <button type="submit">{words.save}</button>
      </form>
      <label className="brand-choice">
        {words.brand}
        <select
          value={brand?.id ?? ''}
          disabled={held}
          onChange={(event) => {
            const brandId = event.target.value || null;
            void attempt(() =>
              change(() => call(`/api/artefacts/${row.id}/brand`, 'PUT', { brandId })),
            );
          }}
        >
          <option value="">{words.noBrand}</option>
          {brand && !brands.value?.some(({ id }) => id === brand.id) && (
            <option value={brand.id}>{brand.name}</option>
          )}
          {brands.value?.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <a className="button plain" href="#/settings/brands">
        <Icon name="settings" /> {words.changeBrands}
      </a>
      <button
        type="button"
        className="plain"
        onClick={() =>
          saveFirst(
            () =>
              void attempt(async () => {
                const made = await call<{ id: string }>(`/api/artefacts/${row.id}/copy`, 'POST');
                location.hash = `/artefacts/${made.id}`;
              }),
          )
        }
      >
        <Icon name="copy" /> {words.makeCopy}
      </button>
      {!row.isTemplate && (
        <button
          type="button"
          className="plain"
          title={words.toTemplateNote}
          onClick={() =>
            saveFirst(
              () =>
                void attempt(async () => {
                  const path = `/api/artefacts/${row.id}/template`;
                  const made = await call<{ id: string }>(path, 'POST');
                  location.hash = `/artefacts/${made.id}`;
                }),
            )
          }
        >
          <Icon name="template" /> {words.toTemplate}
        </button>
      )}
      {hasOriginal && (
        <button type="button" className="plain" onClick={() => download('original')}>
          <Icon name="download" /> {words.downloadOriginal}
        </button>
      )}
      <button
        type="button"
        className="plain danger"
        onClick={() => {
          if (!confirm(words.confirmDeleteArtefact(row.name))) return;
          // Saved first, so that nothing is sent once it is gone.
          saveFirst(
            () =>
              void attempt(async () => {
                await call(`/api/artefacts/${row.id}`, 'DELETE');
                location.hash = '/artefacts';
              }),
          );
        }}
      >
        <Icon name="trash" /> {words.deleteArtefact}
      </button>
    </Drop>
  );
}

/** Netro beside the page. It only proposes, and the person says yes or no. */
function Ask(props: {
  id: string;
  kind: ArtefactRow['kind'];
  page: Page;
  selection: { text: string; shown: string } | undefined;
  save(): Promise<boolean>;
  propose(idea: ArtefactIdea): void;
  waits: boolean;
}) {
  const { id, kind, page, selection, save, propose, waits } = props;
  const [said, setSaid] = useState<Said[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const ask = async (wish: string) => {
    if (busy || waits || wish.trim() === '') return;
    setBusy(true);
    setProblem(undefined);
    setSaid([...said, { from: 'person', text: wish }]);
    setText('');
    // Nothing may be typed under a change that is being made.
    page.hold(true);
    try {
      if (!(await save())) throw new Error(words.saveStates.failed);
      const idea = await call<ArtefactIdea>(`/api/artefacts/${id}/ask`, 'POST', {
        text: wish,
        ...(selection && { selection: selection.text }),
        before: said.slice(-8).map(({ from, text }) => ({ from, text: text.slice(0, 4000) })),
      });
      setSaid([...said, { from: 'person', text: wish }, { from: 'agent', text: idea.say }]);
      page.hold(false);
      propose(idea);
    } catch (error) {
      page.hold(false);
      setSaid(said);
      setText(wish);
      setProblem((error as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="helper">
      <p className="quiet">{words.askNetroNote}</p>
      {said.length === 0 && (
        <p className="ideas">
          {words.askIdeas[kind].map((one) => (
            <button key={one} type="button" disabled={busy || waits} onClick={() => void ask(one)}>
              {one}
            </button>
          ))}
        </p>
      )}
      <div className="said" aria-live="polite">
        {said.map((one, at) => (
          <p key={at} className={one.from}>
            {one.text}
          </p>
        ))}
        {busy && <p className="quiet working">{words.netroWrites}</p>}
      </div>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void ask(text);
        }}
      >
        {selection && (
          <p className="about-part">
            {words.aboutPart} {selection.shown}
          </p>
        )}
        <textarea
          aria-label={words.askNetro}
          placeholder={waits ? words.decideFirst : words.askChange}
          rows={2}
          disabled={waits}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void ask(text);
          }}
        />
        <button
          type="submit"
          className="send"
          aria-label={words.send}
          disabled={busy || waits || text.trim() === ''}
        >
          <Icon name="send" />
        </button>
      </form>
    </div>
  );
}

function Versions(props: {
  id: string;
  shown: number | undefined;
  look(version: ArtefactVersion): void;
}) {
  const { value, problem } = useLoaded<ArtefactVersion[]>(`/api/artefacts/${props.id}/versions`);
  return (
    <>
      <p className="quiet">{problem ?? words.versionsNote}</p>
      <ul className="versions">
        {value?.map((one, at) => (
          <li key={one.version}>
            <button
              type="button"
              className="plain"
              aria-pressed={props.shown === one.version}
              disabled={at === 0 && props.shown === undefined}
              onClick={() => props.look(one)}
            >
              <span>
                <b>{at === 0 ? words.asItIsNow : new Date(one.at).toLocaleString()}</b>
                <span className="about">
                  {words.byWhom(one.by)}
                  {at === 0 && `, ${since(one.at)}`}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
