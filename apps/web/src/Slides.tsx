import {
  type Artefact,
  type Deck,
  type Slide,
  type SlideBox,
  type SlideChart,
  slideLayouts,
  type SlideLayout,
  slideThemes,
} from '@netrobot/api';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openIn, type Places } from './Comments.js';
import { Frame, type Page, useFrame } from './ArtefactFrame.js';
import { sendFile } from './Artefacts.js';
import { Icon } from './Icon.js';
import { SlideText, SlideView } from './SlideView.js';
import { words } from './words.js';
import { forWord } from './writing-parts.js';

const newSlide = (layout: SlideLayout = 'text'): Slide => ({
  id: crypto.randomUUID(),
  layout,
  title: '',
  text: '',
  notes: '',
});

/** What the layout needs to have something to edit. Nothing that is there is taken away. */
export function withLayout(slide: Slide, layout: SlideLayout): Slide {
  return {
    ...slide,
    layout,
    ...(layout === 'two' && { more: slide.more ?? '' }),
    ...(layout === 'table' &&
      !slide.table?.length && { table: Array.from({ length: 3 }, () => ['', '', '']) }),
    ...(layout === 'chart' &&
      !slide.chart?.series.length && {
        chart: {
          type: 'bar' as const,
          labels: ['A', 'B', 'C'],
          series: [{ name: '', values: [1, 2, 3] }],
        },
      }),
  };
}

/** Puts one slide in the place of another. */
export function moved(slides: Slide[], from: number, to: number): Slide[] {
  if (to < 0 || to >= slides.length || from === to) return slides;
  const rest = slides.filter((_, at) => at !== from);
  return [...rest.slice(0, to), slides[from]!, ...rest.slice(to)];
}

/** The slides with all that was done to them, to go back and forth in. */
function useDeck(first: Deck) {
  const [deck, setDeck] = useState(first);
  const [marks, setMarks] = useState<number[]>([]);
  const [held, setHeld] = useState(false);
  const [past, setPast] = useState<{ before: Deck[]; after: Deck[] }>({ before: [], after: [] });
  const now = useRef(first);
  const last = useRef({ what: '', at: 0 });

  const put = useCallback((next: Deck) => {
    now.current = next;
    setDeck(next);
  }, []);
  /** Letters that are typed one after another are one step. */
  const change = useCallback(
    (next: Deck, what = '') => {
      const before = now.current;
      const goesOn =
        what !== '' && last.current.what === what && Date.now() - last.current.at < 1500;
      last.current = { what, at: Date.now() };
      if (!goesOn) {
        setPast(({ before: all }) => ({ before: [...all.slice(-99), before], after: [] }));
      }
      put(next);
    },
    [put],
  );
  const step = (back: boolean) => {
    const { before, after } = past;
    const next = back ? before.at(-1) : after[0];
    if (!next) return false;
    last.current.what = '';
    setPast(
      back
        ? { before: before.slice(0, -1), after: [now.current, ...after] }
        : { before: [...before, now.current], after: after.slice(1) },
    );
    put(next);
    return true;
  };
  const page = useMemo(
    (): Page => ({
      read: () => now.current,
      show: (content, marks = []) => {
        change(content as Deck);
        setMarks(marks);
      },
      hold: setHeld,
      toMarks: () => undefined,
    }),
    [change],
  );
  return { deck, marks, held, change, step, past, page };
}

export default function Slides({ first, deck: given }: { first: Artefact; deck: Deck }) {
  const { id } = first;
  const { deck, marks, held: isLocked, change, step, past, page } = useDeck(given);
  const frame = useFrame(first, page);
  const { attempt, changed } = frame;
  const held = frame.held || isLocked;
  const [chosen, setChosen] = useState(given.slides[0]!.id);
  const [presents, setPresents] = useState(false);
  const { slides } = deck;
  const at = Math.max(
    0,
    slides.findIndex((one) => one.id === chosen),
  );
  const slide = slides[at]!;

  // A slide that Netro changed comes in sight.
  const [shownMarks, setShownMarks] = useState(marks);
  if (shownMarks !== marks) {
    setShownMarks(marks);
    const marked = slides[marks[0] ?? -1];
    if (marked) setChosen(marked.id);
  }

  const update = (next: Partial<Deck>, what?: string) => {
    if (held) return;
    change({ ...deck, ...next }, what);
    changed();
  };
  const edit = (part: Partial<Slide>, what?: string) =>
    update(
      { slides: slides.map((one) => (one === slide ? { ...one, ...part } : one)) },
      what && `${slide.id}/${what}`,
    );
  const add = (one: Slide) => {
    update({ slides: [...slides.slice(0, at + 1), one, ...slides.slice(at + 1)] });
    setChosen(one.id);
  };
  const remove = () => {
    const rest = slides.filter((one) => one !== slide);
    if (rest.length === 0) return;
    setChosen(rest[Math.min(at, rest.length - 1)]!.id);
    update({ slides: rest });
  };
  const move = (from: number, to: number) => update({ slides: moved(slides, from, to) });
  const go = (back: boolean) => {
    if (!held && step(back)) changed();
  };
  const addPicture = (file: File) =>
    void attempt(async () => {
      const query = new URLSearchParams({ name: file.name });
      const added = await sendFile<{ id: string }>(
        `/api/artefacts/${id}/pictures?${query}`,
        await forWord(file),
      );
      edit({ picture: { id: added.id, alt: file.name.replace(/\.[^.]*$/, '') } });
    });

  const [spot, setSpot] = useState<{ slideId: string; x: number; y: number }>();
  const [aims, setAims] = useState(false);
  const isCommenting = frame.pane === 'comments';
  const pins = isCommenting
    ? openIn(frame.comments.value).filter(
        ({ place }) => place.slideId === slide.id && place.x !== undefined,
      )
    : [];
  const here = spot?.slideId === slide.id ? spot : undefined;
  const places: Places = {
    next: here
      ? { place: here, shown: words.spotOn(at + 1) }
      : { place: { slideId: slide.id }, shown: words.openSlide(at + 1) },
    nameOf: ({ slideId }) => {
      if (slideId === undefined) return words.wholeArtefact.slides;
      const number = slides.findIndex(({ id }) => id === slideId);
      return number === -1 ? undefined : words.openSlide(number + 1);
    },
    show: ({ place }) => place.slideId && setChosen(place.slideId),
    done: () => setSpot(undefined),
    choose: (
      <button type="button" aria-pressed={aims} onClick={() => setAims(!aims)}>
        {words.chooseSpot}
      </button>
    ),
  };

  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  const [dragged, setDragged] = useState<number>();

  const button = (
    label: string,
    icon: Parameters<typeof Icon>[0]['name'],
    act: () => void,
    disabled = false,
  ) => (
    <button
      type="button"
      className="plain"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={act}
    >
      <Icon name={icon} />
    </button>
  );
  const themes = [...Object.keys(slideThemes), ...(deck.own ? ['own'] : [])] as Deck['theme'][];
  return (
    <Frame
      frame={frame}
      places={places}
      selection={{
        text: `Slide ${at + 1} is open.`,
        shown: words.openSlide(at + 1),
      }}
      actions={
        <button type="button" onClick={() => setPresents(true)} title={words.presentNote}>
          <Icon name="play" /> <span className="wide-only">{words.present}</span>
        </button>
      }
      tools={
        <fieldset className="tools" disabled={held} aria-label={words.formatting}>
          <button type="button" className="plain" onClick={() => add(newSlide())}>
            <Icon name="plus" /> {words.addSlide}
          </button>
          <span className="rule" />
          <select
            aria-label={words.slideLayout}
            title={words.slideLayout}
            value={slide.layout}
            onChange={(event) => edit(withLayout(slide, event.target.value as SlideLayout))}
          >
            {slideLayouts.map((one) => (
              <option key={one} value={one}>
                {words.slideLayouts[one]}
              </option>
            ))}
          </select>
          <select
            aria-label={words.slideTheme}
            title={words.slideTheme}
            value={deck.theme}
            onChange={(event) => update({ theme: event.target.value as Deck['theme'] })}
          >
            {themes.map((one) => (
              <option key={one} value={one}>
                {words.slideThemes[one]}
              </option>
            ))}
          </select>
          <span className="rule" />
          {button(words.moveUp, 'up', () => move(at, at - 1), at === 0)}
          {button(words.moveDown, 'down', () => move(at, at + 1), at === slides.length - 1)}
          {button(words.copySlide, 'copy', () => add({ ...slide, id: crypto.randomUUID() }))}
          {button(words.deleteSlide, 'trash', remove, slides.length === 1)}
          <span className="rule" />
          {button(words.undo, 'undo', () => go(true), past.before.length === 0)}
          {button(words.redo, 'redo', () => go(false), past.after.length === 0)}
        </fieldset>
      }
    >
      <div className="slide-desk">
        <ol className="slide-list" aria-label={words.slides} ref={list}>
          {slides.map((one, n) => (
            <li
              key={one.id}
              draggable={!held}
              className={dragged === n ? 'dragged' : undefined}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                setDragged(n);
              }}
              onDragEnd={() => setDragged(undefined)}
              onDragOver={(event) => dragged !== undefined && event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (dragged !== undefined) move(dragged, n);
                setDragged(undefined);
              }}
            >
              <button
                type="button"
                className={marks.includes(n) ? 'plain new-slide' : 'plain'}
                aria-label={words.openSlide(n + 1)}
                aria-current={n === at ? 'true' : undefined}
                onClick={() => setChosen(one.id)}
              >
                <span>{n + 1}</span>
                <SlideView artefactId={id} deck={deck} slide={one} />
              </button>
            </li>
          ))}
        </ol>
        <div className="slide-main" key={slide.id}>
          <div className="slide-pins">
            <SlideView
              artefactId={id}
              deck={deck}
              slide={slide}
              {...(!held && {
                edit: (box: SlideBox) =>
                  // These are shown as they are, and changed below the slide.
                  box.part === 'chart' || (box.part === 'picture' && slide.picture) ? undefined : (
                    <Part box={box} slide={slide} edit={edit} addPicture={addPicture} />
                  ),
              })}
            />
            {pins.map((one, n) => (
              <button
                key={one.id}
                type="button"
                className={one.id === frame.thread ? 'pin chosen' : 'pin'}
                style={{ left: `${one.place.x! * 100}%`, top: `${one.place.y! * 100}%` }}
                aria-label={words.pinNumber(n + 1)}
                title={one.comments[0]?.text}
                onClick={() => frame.openThread(one.id)}
              >
                {n + 1}
              </button>
            ))}
            {isCommenting && here && (
              <span
                className="pin new"
                style={{ left: `${here.x * 100}%`, top: `${here.y * 100}%` }}
              />
            )}
            {isCommenting && aims && (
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
          <p className="quiet slide-note">
            {words.slideNumber(at + 1, slides.length)}. {words.slideTextNote}
          </p>
          {!held && slide.layout === 'chart' && slide.chart && (
            <ChartNumbers chart={slide.chart} change={(chart) => edit({ chart }, 'chart')} />
          )}
          {!held && slide.layout === 'table' && slide.table && (
            <TableButtons table={slide.table} change={(table) => edit({ table })} />
          )}
          {!held && slide.layout === 'picture' && slide.picture && (
            <>
              <p className="slide-buttons">
                <ChoosePicture label={words.otherSlidePicture} choose={addPicture} />
              </p>
              <label className="slide-field">
                {words.pictureAlt}
                <input
                  maxLength={500}
                  value={slide.picture.alt}
                  onChange={(event) =>
                    edit({ picture: { ...slide.picture!, alt: event.target.value } }, 'alt')
                  }
                />
              </label>
            </>
          )}
          {['picture', 'table', 'chart'].includes(slide.layout) && (
            <label className="slide-field">
              {words.besideIt}
              <textarea
                rows={2}
                maxLength={10_000}
                disabled={held}
                value={slide.text}
                onChange={(event) => edit({ text: event.target.value }, 'text')}
              />
            </label>
          )}
          <label className="slide-field">
            {words.notes}
            <textarea
              rows={3}
              maxLength={10_000}
              disabled={held}
              value={slide.notes}
              onChange={(event) => edit({ notes: event.target.value }, 'notes')}
            />
          </label>
        </div>
      </div>
      {presents && <Present id={id} deck={deck} start={at} end={() => setPresents(false)} />}
    </Frame>
  );
}

const ChoosePicture = (props: { label: string; choose(file: File): void }) => (
  <label className="button choose-file">
    <Icon name="picture" /> {props.label}
    <input
      type="file"
      accept="image/*"
      onChange={(event) => {
        const [file] = event.target.files ?? [];
        event.target.value = '';
        if (file) props.choose(file);
      }}
    />
  </label>
);

/** One place on the open slide, to write in. */
function Part(props: {
  box: SlideBox;
  slide: Slide;
  edit(part: Partial<Slide>, what?: string): void;
  addPicture(file: File): void;
}) {
  const { box, slide, edit, addPicture } = props;
  const { part } = box;
  const [writes, setWrites] = useState(false);
  if (part === 'chart') return null;
  if (part === 'picture') {
    return (
      <div className="no-picture">
        <ChoosePicture label={words.choosePicture} choose={addPicture} />
      </div>
    );
  }
  if (part === 'table') {
    return (
      <table>
        <tbody>
          {slide.table?.map((row, at) => (
            <tr key={at}>
              {row.map((cell, n) => (
                <td key={n}>
                  <input
                    aria-label={words.cell(at + 1, n + 1)}
                    value={cell}
                    onChange={(event) => {
                      const { value } = event.target;
                      const table = slide.table!.map((one, y) =>
                        y === at ? one.map((old, x) => (x === n ? value : old)) : one,
                      );
                      edit({ table }, `${at}/${n}`);
                    }}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  const value = slide[part] ?? '';
  const name =
    slide.layout === 'quote'
      ? words.slideParts[part === 'text' ? 'quote' : 'who']
      : words.slideParts[part];
  if (writes) {
    return (
      <textarea
        autoFocus
        aria-label={name}
        value={value}
        maxLength={part === 'title' ? 500 : 10_000}
        onChange={(event) => {
          const text = event.target.value;
          edit({ [part]: part === 'title' ? text.replaceAll('\n', ' ') : text }, part);
        }}
        onFocus={(event) => event.target.setSelectionRange(value.length, value.length)}
        onKeyDown={(event) => event.key === 'Escape' && setWrites(false)}
        onBlur={() => setWrites(false)}
      />
    );
  }
  return (
    <div
      className={value.trim() === '' ? 'write-here is-empty' : 'write-here'}
      role="textbox"
      aria-label={name}
      tabIndex={0}
      onFocus={() => setWrites(true)}
    >
      {value.trim() === '' ? name : <SlideText text={value} />}
    </div>
  );
}

function TableButtons(props: { table: string[][]; change(table: string[][]): void }) {
  const { table, change } = props;
  const wide = table[0]?.length ?? 1;
  return (
    <p className="slide-buttons">
      <button type="button" onClick={() => change([...table, Array<string>(wide).fill('')])}>
        {words.addRow}
      </button>
      <button
        type="button"
        disabled={wide >= 12}
        onClick={() => change(table.map((row) => [...row, '']))}
      >
        {words.addColumn}
      </button>
      <button type="button" disabled={table.length < 2} onClick={() => change(table.slice(0, -1))}>
        {words.deleteRow}
      </button>
      <button
        type="button"
        disabled={wide < 2}
        onClick={() => change(table.map((row) => row.slice(0, -1)))}
      >
        {words.deleteColumn}
      </button>
    </p>
  );
}

/** A number while it is typed, so that "-" and "1." do not vanish. */
function NumberField(props: { label: string; value: number; change(value: number): void }) {
  const [typed, setTyped] = useState<string>();
  return (
    <input
      inputMode="decimal"
      aria-label={props.label}
      value={typed ?? String(props.value)}
      onChange={(event) => {
        setTyped(event.target.value);
        const value = Number(event.target.value.replace(',', '.'));
        if (event.target.value.trim() !== '' && Number.isFinite(value)) props.change(value);
      }}
      onBlur={() => setTyped(undefined)}
    />
  );
}

function ChartNumbers({ chart, change }: { chart: SlideChart; change(chart: SlideChart): void }) {
  const { type, labels, series } = chart;
  const setSeries = (n: number, part: Partial<SlideChart['series'][number]>) =>
    change({ ...chart, series: series.map((one, at) => (at === n ? { ...one, ...part } : one)) });
  const dropLabel = (n: number) =>
    change({
      ...chart,
      labels: labels.filter((_, at) => at !== n),
      series: series.map((one) => ({ ...one, values: one.values.filter((_, at) => at !== n) })),
    });
  return (
    <fieldset className="chart-numbers">
      <legend>{words.chartNumbers}</legend>
      <label>
        {words.chartType}{' '}
        <select
          value={type}
          onChange={(event) => change({ ...chart, type: event.target.value as SlideChart['type'] })}
        >
          {(['bar', 'line', 'pie'] as const).map((one) => (
            <option key={one} value={one}>
              {words.chartTypes[one]}
            </option>
          ))}
        </select>
      </label>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <td />
              {series.map((one, n) => (
                <th key={n}>
                  <input
                    aria-label={words.chartName(n + 1)}
                    placeholder={words.chartName(n + 1)}
                    maxLength={100}
                    value={one.name}
                    onChange={(event) => setSeries(n, { name: event.target.value })}
                  />
                </th>
              ))}
              <td />
            </tr>
          </thead>
          <tbody>
            {labels.map((label, at) => (
              <tr key={at}>
                <th>
                  <input
                    aria-label={words.chartLabel(at + 1)}
                    maxLength={100}
                    value={label}
                    onChange={(event) =>
                      change({
                        ...chart,
                        labels: labels.map((one, n) => (n === at ? event.target.value : one)),
                      })
                    }
                  />
                </th>
                {series.map((one, n) => (
                  <td key={n}>
                    <NumberField
                      label={words.chartValue(one.name, label)}
                      value={one.values[at] ?? 0}
                      change={(value) =>
                        setSeries(n, { values: one.values.map((v, m) => (m === at ? value : v)) })
                      }
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    className="plain"
                    aria-label={words.remove(label)}
                    title={words.takeAway}
                    disabled={labels.length === 1}
                    onClick={() => dropLabel(at)}
                  >
                    <Icon name="close" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="slide-buttons">
        <button
          type="button"
          disabled={labels.length >= 60}
          onClick={() =>
            change({
              ...chart,
              labels: [...labels, ''],
              series: series.map((one) => ({ ...one, values: [...one.values, 0] })),
            })
          }
        >
          {words.addLabel}
        </button>
        {type !== 'pie' && (
          <>
            <button
              type="button"
              disabled={series.length >= 8}
              onClick={() =>
                change({
                  ...chart,
                  series: [...series, { name: '', values: labels.map(() => 0) }],
                })
              }
            >
              {words.addSeries}
            </button>
            {series.length > 1 && (
              <button
                type="button"
                onClick={() => change({ ...chart, series: series.slice(0, -1) })}
              >
                {words.remove(series.at(-1)!.name || words.chartName(series.length))}
              </button>
            )}
          </>
        )}
      </p>
    </fieldset>
  );
}

/** One slide after another on the whole screen. */
function Present(props: { id: string; deck: Deck; start: number; end(): void }) {
  const { id, deck, start, end } = props;
  const [at, setAt] = useState(start);
  const box = useRef<HTMLDivElement>(null);
  const last = deck.slides.length - 1;
  const ended = useRef(end);
  useEffect(() => {
    ended.current = end;
  });
  useEffect(() => {
    const now = box.current!;
    now.focus();
    // Where the browser does not allow it, the slides still fill the window.
    void now.requestFullscreen?.().catch(() => undefined);
    const left = () => document.fullscreenElement === null && ended.current();
    document.addEventListener('fullscreenchange', left);
    return () => {
      document.removeEventListener('fullscreenchange', left);
      if (document.fullscreenElement === now) void document.exitFullscreen();
    };
  }, []);
  const go = (by: number) => setAt((now) => Math.max(0, Math.min(last, now + by)));
  return (
    <div
      className="present"
      role="dialog"
      aria-label={words.present}
      tabIndex={-1}
      ref={box}
      onClick={(event) => go(event.clientX < innerWidth / 4 ? -1 : 1)}
      onKeyDown={(event) => {
        const { key } = event;
        if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(key)) go(1);
        else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(key)) go(-1);
        else if (key === 'Home') setAt(0);
        else if (key === 'End') setAt(last);
        else if (key === 'Escape') end();
        else return;
        event.preventDefault();
      }}
    >
      <SlideView artefactId={id} deck={deck} slide={deck.slides[at]!} />
      <button
        type="button"
        aria-label={words.close}
        onClick={(event) => {
          event.stopPropagation();
          end();
        }}
      >
        <Icon name="close" />
      </button>
      <span className="only-read" role="status">
        {words.slideNumber(at + 1, last + 1)}
      </span>
    </div>
  );
}
