import type { Artefact, ArtefactIdea, ArtefactRow, ArtefactVersion, DocNode } from '@netrobot/api';
import type { Editor, JSONContent } from '@tiptap/core';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { call, useLoaded } from './api.js';
import { sendFile, since } from './Artefacts.js';
import { served } from './base.js';
import { Drop } from './Drop.js';
import { Icon } from './Icon.js';
import { Pane } from './Pane.js';
import { words } from './words.js';
import { forWord, headingsIn, markNew, writingParts } from './writing-parts.js';

type State = 'saved' | 'typing' | 'saving' | 'failed' | 'behind';
type Said = { from: 'person' | 'agent'; text: string };
/** How long after the last letter it is saved. */
const pause = 900;

export default function Writing({ id }: { id: string }) {
  const [first, setFirst] = useState<Artefact>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    call<Artefact>(`/api/artefacts/${id}`).then(setFirst, (error: Error) =>
      setProblem(error.message),
    );
  }, [id]);
  if (!first) return <p className="center">{problem ?? words.loading}</p>;
  return <Sheet first={first} />;
}

/** Keeps the server and the screen the same, whoever writes. */
function useSaving(first: Artefact, editor: Editor | null, held: boolean) {
  const { id } = first;
  const [row, setRow] = useState<ArtefactRow>(first);
  const [state, setState] = useState<State>('saved');
  const [problem, setProblem] = useState<string>();
  const now = useRef({ revision: first.revision, dirty: false, name: first.name, held });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    now.current.held = held;
  }, [held]);

  const take = useCallback((next: ArtefactRow) => {
    now.current.revision = next.revision;
    setRow(next);
  }, []);

  /** Saves what was written since, after any save under way. Says whether all of it is kept. */
  const save = useCallback(
    (over = false): Promise<boolean> => {
      clearTimeout(timer.current);
      const work = queue.current.then(async () => {
        if (!editor || !now.current.dirty) return true;
        now.current.dirty = false;
        setState('saving');
        try {
          if (over) take(await call<Artefact>(`/api/artefacts/${id}`));
          take(
            await call<ArtefactRow>(`/api/artefacts/${id}`, 'PUT', {
              revision: now.current.revision,
              content: editor.getJSON(),
              ...(now.current.name.trim() && { name: now.current.name }),
            }),
          );
          setProblem(undefined);
          setState(now.current.dirty ? 'typing' : 'saved');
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
    [editor, id, take],
  );

  const changed = useCallback(
    (name?: string) => {
      now.current.dirty = true;
      if (name !== undefined) now.current.name = name;
      setState((state) => (state === 'behind' ? state : 'typing'));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), pause);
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
    editor?.commands.setContent(next.content as JSONContent, { emitUpdate: false });
  }, [editor, id, take]);

  // Others can write in it while it is open.
  useEffect(() => {
    const look = setInterval(() => {
      const { dirty, held, revision } = now.current;
      if (dirty || held || document.hidden) return;
      void call<{ revision: number }>(`/api/artefacts/${id}/revision`)
        .then((there) => {
          const { dirty, held } = now.current;
          if (there.revision === revision || revision !== now.current.revision) return;
          if (!dirty && !held) void load().catch(() => undefined);
        })
        .catch(() => undefined);
    }, 4000);
    return () => clearInterval(look);
  }, [id, load]);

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
      // The editor is gone after this, so what is in it is read now.
      void save();
    };
  }, [save]);

  return { row, state, problem, save, changed, load };
}

function Sheet({ first }: { first: Artefact }) {
  const { id } = first;
  const [pane, setPane] = useState<'ask' | 'versions'>();
  const [idea, setIdea] = useState<{ before: JSONContent; count: number }>();
  const [old, setOld] = useState<ArtefactVersion>();
  const [name, setName] = useState(first.name);
  const [failed, setFailed] = useState<string>();
  const [showsLeftOut, setShowsLeftOut] = useState(first.revision === 1);
  const held = idea !== undefined || old !== undefined;
  const onChange = useRef<() => void>(undefined);
  const onFiles = useRef<(files: File[]) => boolean>(undefined);

  const editor = useEditor({
    extensions: writingParts(id),
    // The page allows no styles but its own. What the editor needs is in style.css.
    injectCSS: false,
    content: first.content as JSONContent,
    onUpdate: () => onChange.current?.(),
    editorProps: {
      attributes: { class: 'paper', 'aria-label': words.documentText },
      handlePaste: (_, event) =>
        onFiles.current?.([...(event.clipboardData?.files ?? [])]) ?? false,
      handleDrop: (_, event) => onFiles.current?.([...(event.dataTransfer?.files ?? [])]) ?? false,
    },
  });
  const { row, state, problem, save, changed, load } = useSaving(first, editor, held);
  const headings = useEditorState({
    editor,
    selector: ({ editor }) => headingsIn(editor.getJSON()),
  });

  const attempt = async (work: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await work();
    } catch (error) {
      setFailed((error as Error).message);
    }
  };
  const addPictures = (files: File[]) => {
    const pictures = files.filter(({ type }) => type.startsWith('image/'));
    if (pictures.length === 0) return false;
    void attempt(async () => {
      for (const file of pictures) {
        const query = new URLSearchParams({ name: file.name });
        const added = await sendFile<{ id: string }>(
          `/api/artefacts/${id}/pictures?${query}`,
          await forWord(file),
        );
        const alt = file.name.replace(/\.[^.]*$/, '');
        editor
          .chain()
          .focus()
          .insertContent({ type: 'picture', attrs: { id: added.id, alt } })
          .run();
      }
    });
    return true;
  };
  useEffect(() => {
    onChange.current = () => changed();
    onFiles.current = addPictures;
  });
  // What was given another name elsewhere is shown so here.
  const [shownName, setShownName] = useState(row.name);
  if (shownName !== row.name) {
    setShownName(row.name);
    if (state === 'saved') setName(row.name);
  }

  const show = (content: DocNode, marks: number[] = []) => {
    editor
      .chain()
      .setContent(content as JSONContent, { emitUpdate: false })
      .command(({ tr }) => {
        tr.setMeta(markNew, marks);
        return true;
      })
      .run();
  };
  const propose = (given: ArtefactIdea) => {
    if (!given.content) return;
    const before = editor.getJSON();
    show(given.content, given.changed);
    editor.setEditable(false, false);
    setIdea({ before, count: given.changed.length });
    requestAnimationFrame(() =>
      document.querySelector('.new-part')?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
    );
  };
  const decide = (yes: boolean) => {
    if (!idea) return;
    show((yes ? editor.getJSON() : idea.before) as DocNode);
    editor.setEditable(true, false);
    setIdea(undefined);
    if (yes) changed();
  };
  const look = (version: ArtefactVersion | undefined) =>
    void attempt(async () => {
      if (!version) await load();
      else {
        if (!old && !(await save())) return;
        show(await call<DocNode>(`/api/artefacts/${id}/versions/${version.version}`));
      }
      editor.setEditable(version === undefined, false);
      setOld(version);
    });
  const goBack = () =>
    void attempt(async () => {
      await call(`/api/artefacts/${id}/versions/${old!.version}/restore`, 'POST');
      await load();
      editor.setEditable(true, false);
      setOld(undefined);
    });
  const openPane = (next: typeof pane) => {
    if (old) look(undefined);
    if (idea) decide(false);
    setPane(next === pane ? undefined : next);
  };
  const saveFirst = (then: () => void) => void save().then((isKept) => isKept && then());
  const download = (what: 'word' | 'original') =>
    saveFirst(() => {
      const link = document.createElement('a');
      link.href = served(`/api/artefacts/${id}/${what}`);
      link.download = '';
      link.click();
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
            {words.saveStates[state]}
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
          <button
            type="button"
            className="plain"
            aria-label={words.downloadWord}
            title={words.downloadWord}
            disabled={held}
            onClick={() => download('word')}
          >
            <Icon name="download" />
          </button>
          <More
            row={row}
            hasOriginal={first.hasOriginal}
            attempt={attempt}
            saveFirst={saveFirst}
            download={download}
          />
          <button type="button" aria-pressed={pane === 'ask'} onClick={() => openPane('ask')}>
            {words.askNetro}
          </button>
        </header>
        <Tools editor={editor} disabled={held} addPictures={addPictures} />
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
            <span>{words.netroChanged(idea.count)}</span>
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
                      block: 'start',
                      behavior: 'smooth',
                    })
                  }
                >
                  {text}
                </button>
              ))}
            </div>
          )}
          <EditorContent editor={editor} className="paper-holder" />
        </div>
      </div>
      {pane === 'ask' && (
        <Pane title={words.askNetro} close={() => openPane(undefined)}>
          <Ask id={id} editor={editor} save={save} propose={propose} waits={idea !== undefined} />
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

function More(props: {
  row: ArtefactRow;
  hasOriginal: boolean;
  attempt(work: () => Promise<unknown>): Promise<void>;
  saveFirst(then: () => void): void;
  download(what: 'original'): void;
}) {
  const { row, hasOriginal, attempt, saveFirst, download } = props;
  const { value, reload } = useLoaded<ArtefactRow[]>('/api/artefacts');
  const [folder, setFolder] = useState(row.folder);
  const folders = [...new Set((value ?? []).map((one) => one.folder).filter(Boolean))];
  const sort = (event: FormEvent) => {
    event.preventDefault();
    void attempt(() => call(`/api/artefacts/${row.id}/folder`, 'PUT', { folder }));
  };
  return (
    <Drop icon="dots" label={words.moreActions} compact onOpen={() => void reload()}>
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

const styles = ['paragraph', 'h1', 'h2', 'h3', 'h4', 'quote', 'code'] as const;

/** The buttons above the page. */
function Tools(props: { editor: Editor; disabled: boolean; addPictures(files: File[]): boolean }) {
  const { editor, disabled, addPictures } = props;
  const [link, setLink] = useState<string>();
  const on = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      strike: editor.isActive('strike'),
      bullets: editor.isActive('bulletList'),
      numbers: editor.isActive('orderedList'),
      link: editor.getAttributes('link')['href'] as string | undefined,
      table: editor.isActive('table'),
      style: editor.isActive('heading')
        ? `h${editor.getAttributes('heading')['level']}`
        : editor.isActive('blockquote')
          ? 'quote'
          : editor.isActive('codeBlock')
            ? 'code'
            : 'paragraph',
      undo: editor.can().undo(),
      redo: editor.can().redo(),
    }),
  });
  const run = () => editor.chain().focus();
  const button = (label: string, shown: React.ReactNode, act: () => void, isOn?: boolean) => (
    <button
      type="button"
      className="plain"
      aria-label={label}
      title={label}
      {...(isOn !== undefined && { 'aria-pressed': isOn })}
      // The page keeps what is selected.
      onMouseDown={(event) => event.preventDefault()}
      onClick={act}
    >
      {shown}
    </button>
  );
  const choose = (style: string) => {
    const plain = run().clearNodes();
    if (style === 'quote') plain.setBlockquote().run();
    else if (style === 'code') plain.setCodeBlock().run();
    else if (style === 'paragraph') plain.run();
    else plain.setHeading({ level: Number(style[1]) as 1 | 2 | 3 | 4 }).run();
  };
  const setHref = (event: FormEvent) => {
    event.preventDefault();
    const typed = link!.trim();
    const all = run().extendMarkRange('link');
    if (typed === '') all.unsetLink().run();
    else {
      const href = /^[a-z][a-z0-9+.-]*:/i.test(typed)
        ? typed
        : typed.includes('@') && !typed.includes('/')
          ? `mailto:${typed}`
          : `https://${typed}`;
      if (editor.state.selection.empty && !on.link) {
        run()
          .insertContent({ type: 'text', text: typed, marks: [{ type: 'link', attrs: { href } }] })
          .run();
      } else all.setLink({ href }).run();
    }
    setLink(undefined);
  };
  return (
    <fieldset className="tools" disabled={disabled} aria-label={words.formatting}>
      <select
        aria-label={words.textStyle}
        value={on.style}
        onChange={(event) => choose(event.target.value)}
      >
        {styles.map((style) => (
          <option key={style} value={style}>
            {words.textStyles[style]}
          </option>
        ))}
      </select>
      {button(words.bold, <b>B</b>, () => run().toggleBold().run(), on.bold)}
      {button(words.italic, <i>I</i>, () => run().toggleItalic().run(), on.italic)}
      {button(words.strike, <s>S</s>, () => run().toggleStrike().run(), on.strike)}
      <span className="rule" />
      {button(
        words.bullets,
        <Icon name="bullets" />,
        () => run().toggleBulletList().run(),
        on.bullets,
      )}
      {button(
        words.numbers,
        <Icon name="numbers" />,
        () => run().toggleOrderedList().run(),
        on.numbers,
      )}
      {button(
        words.link,
        <Icon name="link" />,
        () => setLink(link === undefined ? (on.link ?? '') : undefined),
        on.link !== undefined,
      )}
      <span className="rule" />
      <label className="button plain choose-file" title={words.addPicture}>
        <Icon name="picture" />
        <span className="name only-read">{words.addPicture}</span>
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            addPictures(files);
          }}
        />
      </label>
      {button(words.addTable, <Icon name="table" />, () =>
        run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      )}
      {button(words.pageBreak, <Icon name="pageBreak" />, () =>
        run().insertContent({ type: 'pageBreak' }).run(),
      )}
      <span className="rule" />
      {on.undo && button(words.undo, <Icon name="undo" />, () => run().undo().run())}
      {on.redo && button(words.redo, <Icon name="redo" />, () => run().redo().run())}
      {on.table && (
        <span className="table-tools">
          <button type="button" onClick={() => run().addRowAfter().run()}>
            {words.addRow}
          </button>
          <button type="button" onClick={() => run().addColumnAfter().run()}>
            {words.addColumn}
          </button>
          <button type="button" onClick={() => run().deleteRow().run()}>
            {words.deleteRow}
          </button>
          <button type="button" onClick={() => run().deleteColumn().run()}>
            {words.deleteColumn}
          </button>
          <button type="button" onClick={() => run().deleteTable().run()}>
            {words.deleteTable}
          </button>
        </span>
      )}
      {link !== undefined && (
        <form className="link-form" onSubmit={setHref}>
          <input
            autoFocus
            aria-label={words.linkTo}
            placeholder="https://"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => event.key === 'Escape' && setLink(undefined)}
          />
          <button type="submit">{words.save}</button>
        </form>
      )}
    </fieldset>
  );
}

/** Netro beside the page. It only proposes, and the person says yes or no. */
function Ask(props: {
  id: string;
  editor: Editor;
  save(): Promise<boolean>;
  propose(idea: ArtefactIdea): void;
  waits: boolean;
}) {
  const { id, editor, save, propose, waits } = props;
  const [said, setSaid] = useState<Said[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const selection = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { from, to } = editor.state.selection;
      return editor.state.doc.textBetween(from, to, '\n').slice(0, 20_000);
    },
  });
  const ask = async (wish: string) => {
    if (busy || waits || wish.trim() === '') return;
    setBusy(true);
    setProblem(undefined);
    setSaid([...said, { from: 'person', text: wish }]);
    setText('');
    // Nothing may be typed under a change that is being made.
    editor.setEditable(false, false);
    try {
      if (!(await save())) throw new Error(words.saveStates.failed);
      const idea = await call<ArtefactIdea>(`/api/artefacts/${id}/ask`, 'POST', {
        text: wish,
        ...(selection.trim() && { selection }),
        before: said.slice(-8).map(({ from, text }) => ({ from, text: text.slice(0, 4000) })),
      });
      setSaid([...said, { from: 'person', text: wish }, { from: 'agent', text: idea.say }]);
      editor.setEditable(true, false);
      propose(idea);
    } catch (error) {
      editor.setEditable(true, false);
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
          {words.askIdeas.map((one) => (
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
        {selection.trim() && (
          <p className="about-part">
            {words.aboutPart} <q>{selection.trim().slice(0, 80)}</q>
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
