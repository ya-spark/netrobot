import type { Artefact, ArtefactContent, Deck } from '@netrobot/api';
import type { Editor, JSONContent } from '@tiptap/core';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { type FormEvent, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { call } from './api.js';
import { Frame, type Page, useFrame } from './ArtefactFrame.js';
import { sendFile } from './Artefacts.js';
import { Icon } from './Icon.js';
import { words } from './words.js';
import { openIn, type Places } from './Comments.js';
import { forWord, headingsIn, markNew, notes, placeOf, writingParts } from './writing-parts.js';

const Slides = lazy(() => import('./Slides.js'));

export default function Writing({ id }: { id: string }) {
  const [first, setFirst] = useState<Artefact>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    call<Artefact>(`/api/artefacts/${id}`).then(setFirst, (error: Error) =>
      setProblem(error.message),
    );
  }, [id]);
  if (!first) return <p className="center">{problem ?? words.loading}</p>;
  return first.kind === 'slides' ? (
    <Slides first={first} deck={first.content as Deck} />
  ) : (
    <Sheet first={first} />
  );
}

/** The document in the editor, as the frame around it needs it. */
const pageOf = (editor: Editor): Page => ({
  read: () => editor.getJSON() as ArtefactContent,
  show: (content, marks = []) => {
    editor
      .chain()
      .setContent(content as JSONContent, { emitUpdate: false })
      .command(({ tr }) => {
        tr.setMeta(markNew, marks);
        return true;
      })
      .run();
  },
  hold: (on) => editor.setEditable(!on, false),
  toMarks: () =>
    document
      .querySelector('.paper .new-part')
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
});

function Sheet({ first }: { first: Artefact }) {
  const { id } = first;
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
  const page = useMemo(() => pageOf(editor), [editor]);
  const frame = useFrame(first, page);
  const { held, attempt, changed } = frame;
  const headings = useEditorState({
    editor,
    selector: ({ editor }) => headingsIn(editor.getJSON()),
  });
  const selected = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { from, to } = editor.state.selection;
      return editor.state.doc.textBetween(from, to, '\n').slice(0, 20_000);
    },
  });

  const { thread } = frame;
  const all = frame.comments.value;
  useEffect(() => {
    const threads = openIn(all).map(({ id, place }) => ({ id, place }));
    editor.view.dispatch(editor.state.tr.setMeta(notes, { threads, chosen: thread }));
  }, [editor, all, thread]);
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
  const places: Places = {
    next: place?.quote
      ? { place, shown: short(place.quote) }
      : { place: {}, shown: words.wholeArtefact.document },
    nameOf: ({ quote }, threadId) =>
      quote === undefined
        ? words.wholeArtefact.document
        : all?.threads.some(({ id, resolved }) => id === threadId && resolved) ||
            found.includes(threadId)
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
  return (
    <Frame
      frame={frame}
      places={places}
      tools={<Tools editor={editor} disabled={held} addPictures={addPictures} />}
      selection={
        selected.trim() === ''
          ? undefined
          : { text: selected, shown: `“${selected.trim().slice(0, 80)}”` }
      }
    >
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
        <EditorContent
          editor={editor}
          className="paper-holder"
          onClick={(event) => {
            const on = (event.target as Element).closest('[data-thread]');
            const isSelecting = !editor.state.selection.empty;
            if (on && !isSelecting) frame.openThread(on.getAttribute('data-thread')!);
          }}
        />
      </div>
    </Frame>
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
