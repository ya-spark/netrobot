import {
  type Artefact,
  type ArtefactContent,
  type Deck,
  diagramStarts,
  type Sheet,
  type UsedBrand,
} from '@netrobot/api';
import type { Editor, JSONContent } from '@tiptap/core';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { type FormEvent, lazy, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { call } from './api.js';
import { brandIn, pageClass, pageStyle, SheetBrand } from './Branded.js';
import { newChart } from './ChartNumbers.js';
import { FromSheet } from './DrawnParts.js';
import { Frame, type Page, useFrame } from './ArtefactFrame.js';
import { sendFile } from './Artefacts.js';
import { Icon } from './Icon.js';
import { words } from './words.js';
import { useWordPlaces } from './places.js';
import { Source } from './SlideView.js';
import { forWord, headingsIn, markNew, writingParts } from './writing-parts.js';

const Slides = lazy(() => import('./Slides.js'));
const Sheets = lazy(() => import('./Sheets.js'));

export default function Writing({ id }: { id: string }) {
  const [first, setFirst] = useState<Artefact>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    call<Artefact>(`/api/artefacts/${id}`).then(setFirst, (error: Error) =>
      setProblem(error.message),
    );
  }, [id]);
  if (!first) return <p className="center">{problem ?? words.loading}</p>;
  if (first.kind === 'sheet') return <Sheets first={first} sheet={first.content as Sheet} />;
  return first.kind === 'slides' ? (
    <Slides first={first} deck={first.content as Deck} />
  ) : (
    <Paper first={first} />
  );
}

/** The document in the editor, as the frame around it needs it. */
const pageOf = (
  editor: Editor,
  brand: { current: UsedBrand | undefined },
  setBrand: (brand: UsedBrand | undefined) => void,
): Page => ({
  read: () =>
    ({
      ...editor.getJSON(),
      ...(brand.current && { attrs: { brand: brand.current } }),
    }) as unknown as ArtefactContent,
  show: (content, marks = []) => {
    brand.current = brandIn(content);
    setBrand(brand.current);
    const { from, to } = editor.state.selection;
    editor
      .chain()
      .setContent(content as JSONContent, { emitUpdate: false })
      .command(({ tr }) => {
        // The cursor stays about where it was.
        const at = (place: number) => tr.doc.resolve(Math.min(place, tr.doc.content.size));
        tr.setSelection(TextSelection.between(at(from), at(to)));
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

function Paper({ first }: { first: Artefact }) {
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
  const [brand, setBrand] = useState(() => brandIn(first.content));
  const brandNow = useRef(brand);
  const page = useMemo(() => pageOf(editor, brandNow, setBrand), [editor]);
  const frame = useFrame(first, page);
  const { held, attempt, changed } = frame;
  const headings = useEditorState({
    editor,
    selector: ({ editor }) => headingsIn(editor.getJSON()),
  });
  const selected = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { selection, doc } = editor.state;
      if (selection instanceof NodeSelection && isDrawn(selection.node.type.name)) {
        return words.theDrawing(JSON.stringify(selection.node.attrs)).slice(0, 20_000);
      }
      return doc.textBetween(selection.from, selection.to, '\n').slice(0, 20_000);
    },
  });

  const source = useContext(Source);
  const logo = brand?.logo && source(id, brand.logo);

  const places = useWordPlaces(editor, frame.comments.value?.threads, frame.thread);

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
      putNumbers={(numbers) => {
        // A chart that is chosen shows them, and else they are a table.
        const { selection } = editor.state;
        const isChart = selection instanceof NodeSelection && selection.node.type.name === 'chart';
        const made = isChart
          ? editor.chain().updateAttributes('chart', { ...numbers })
          : editor.chain().insertContent({ type: 'numbers', attrs: { ...numbers } });
        made.focus().run();
      }}
      tools={
        <Tools
          editor={editor}
          disabled={held}
          addPictures={addPictures}
          addNumbers={() => frame.openPane('numbers')}
        />
      }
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
        <SheetBrand value={brand}>
          <FromSheet value={() => frame.openPane('numbers')}>
            <EditorContent
              editor={editor}
              className={`paper-holder ${pageClass(brand)}`}
              style={pageStyle(brand, logo)}
              onClick={(event) => {
                const on = (event.target as Element).closest('[data-thread]');
                const isSelecting = !editor.state.selection.empty;
                if (on && !isSelecting) frame.openThread(on.getAttribute('data-thread')!);
              }}
            />
          </FromSheet>
        </SheetBrand>
      </div>
    </Frame>
  );
}

const isDrawn = (type: string) => type === 'chart' || type === 'diagram';

/** Puts it below the part that is open, or in its place if that is empty, and chooses it. */
function putBelow(editor: Editor, part: JSONContent) {
  const { $to, to } = editor.state.selection;
  const isOpen = $to.depth > 0;
  const isEmpty = isOpen && $to.node(1).isTextblock && $to.node(1).content.size === 0;
  const at = isEmpty ? $to.before(1) : isOpen ? $to.after(1) : to;
  editor
    .chain()
    .insertContentAt(isEmpty ? { from: at, to: $to.after(1) } : at, part)
    .setNodeSelection(at)
    .scrollIntoView()
    .run();
}

const styles = ['paragraph', 'h1', 'h2', 'h3', 'h4', 'quote', 'code'] as const;

/** The buttons above the page. */
function Tools(props: {
  editor: Editor;
  disabled: boolean;
  addPictures(files: File[]): boolean;
  addNumbers(): void;
}) {
  const { editor, disabled, addPictures, addNumbers } = props;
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
      table: editor.isActive('table') && !editor.isActive('numbers'),
      numbersOf: editor.isActive('numbers')
        ? (editor.getAttributes('numbers') as { sheet: string; name: string })
        : undefined,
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
      {button(words.sheetNumbers, <Icon name="sheet" />, addNumbers)}
      {button(words.slideLayouts.chart, <Icon name="chartBars" />, () =>
        putBelow(editor, { type: 'chart', attrs: { chart: newChart() } }),
      )}
      {button(words.addDiagram, <Icon name="diagram" />, () =>
        putBelow(editor, { type: 'diagram', attrs: { text: diagramStarts.flow } }),
      )}
      {button(words.pageBreak, <Icon name="pageBreak" />, () =>
        run().insertContent({ type: 'pageBreak' }).run(),
      )}
      <span className="rule" />
      {on.undo && button(words.undo, <Icon name="undo" />, () => run().undo().run())}
      {on.redo && button(words.redo, <Icon name="redo" />, () => run().redo().run())}
      {on.numbersOf && (
        <span className="table-tools">
          <span className="quiet">{on.numbersOf.name}</span>
          <a className="button" href={`#/artefacts/${on.numbersOf.sheet}`}>
            {words.openSheet}
          </a>
          <button
            type="button"
            title={words.stopFollowingNote}
            onClick={() => {
              const { from, to, $from } = editor.state.selection;
              const node = editor.state.doc.nodeAt(from);
              const place =
                node?.type.name === 'numbers'
                  ? { node, from, to }
                  : Array.from({ length: $from.depth }, (_, n) => $from.depth - n)
                      .filter((depth) => $from.node(depth).type.name === 'numbers')
                      .map((depth) => ({
                        node: $from.node(depth),
                        from: $from.before(depth),
                        to: $from.after(depth),
                      }))[0];
              if (!place) return;
              const table = (place.node.toJSON() as JSONContent).content ?? [];
              editor
                .chain()
                .focus()
                .insertContentAt({ from: place.from, to: place.to }, table)
                .run();
            }}
          >
            {words.stopFollowing}
          </button>
        </span>
      )}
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
