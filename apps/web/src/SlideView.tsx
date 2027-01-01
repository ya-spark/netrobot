import {
  boxesOf,
  brandPlaces,
  type Deck,
  fontStack,
  linesOf,
  lookOf,
  type Slide,
  type SlideBox,
  type SlideChart,
  slideSize,
} from '@netrobot/api';
import { createContext, type CSSProperties, type ReactNode, useContext } from 'react';
import { served } from './base.js';
import { Diagram } from './Diagram.js';

/** The width of a slide in points, which is what sizes on it are counted in. */
const width = slideSize.width * 72;
export const points = (size: number) => `${(size / width) * 100}cqw`;
type Look = ReturnType<typeof lookOf>;

/** Text with its dots and what is bold. */
export const SlideText = ({ text }: { text: string }) =>
  linesOf(text).map(({ bullet, level, runs }, at) => (
    <span
      key={at}
      className={bullet ? 'line dot' : 'line'}
      style={{ '--level': level } as CSSProperties}
    >
      {runs.map((run, n) => (run.bold ? <b key={n}>{run.text}</b> : run.text))}
      {runs.length === 0 && '\u00a0'}
    </span>
  ));

/** Steps that people count in, from below the lowest value to above the highest. */
export function ticksFor(values: number[], most = 5): number[] {
  const [low, high] = [Math.min(0, ...values), Math.max(0, ...values)];
  if (low === high) return [0, 1];
  const rough = (high - low) / most;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((one) => one * ten >= rough)! * ten;
  const ticks: number[] = [];
  for (let n = Math.floor(low / step); n * step < high + step; n++) {
    ticks.push(Number((n * step).toPrecision(12)));
    if (n * step >= high) break;
  }
  return ticks;
}

const said = (value: number) =>
  Math.abs(value) >= 10_000
    ? new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
    : new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(value);

/** A column that is round at its end and square where it stands. */
function column(x: number, zero: number, end: number, wide: number) {
  const round = Math.min(4, wide / 2, Math.abs(end - zero));
  const back = end < zero ? round : -round;
  return `M${x} ${zero}V${end + back}Q${x} ${end} ${x + round} ${end}H${x + wide - round}Q${x + wide} ${end} ${x + wide} ${end + back}V${zero}Z`;
}

export function Chart({
  chart,
  look,
  w,
  h,
}: {
  chart: SlideChart;
  look: Look;
  w: number;
  h: number;
}) {
  const { type, labels, series } = chart;
  if (labels.length === 0 || series.length === 0) return null;
  const isPie = type === 'pie';
  const shown = isPie ? series.slice(0, 1) : series;
  const keys = isPie ? labels : series.length > 1 ? series.map(({ name }) => name) : [];
  const colour = (at: number) => look.series[at % look.series.length]!;
  const legend = keys.length > 0 && (
    <div className="legend" style={{ color: look.quiet, fontSize: points(12) }}>
      {keys.map((name, at) => (
        <span key={at}>
          <i style={{ background: colour(at) }} /> {name}
        </span>
      ))}
    </div>
  );
  const high = h - (keys.length > 0 ? 28 : 0);
  const letters = { fontSize: 12, fill: look.quiet };
  let drawn: ReactNode;
  if (isPie) {
    const values = shown[0]!.values.map((value) => Math.max(0, value));
    const total = values.reduce((sum, value) => sum + value, 0);
    const radius = Math.min(w, high) / 2 - 8;
    const point = (share: number, far = radius) => {
      const angle = share * 2 * Math.PI - Math.PI / 2;
      return `${w / 2 + far * Math.cos(angle)} ${high / 2 + far * Math.sin(angle)}`;
    };
    const starts = values.map((_, at) => values.slice(0, at).reduce((sum, one) => sum + one, 0));
    drawn = values.map((value, at) => {
      if (value === 0) return null;
      const [from, to] = [starts[at]! / total, (starts[at]! + value) / total];
      const share = to - from;
      const path =
        share > 0.9999
          ? `M${point(0)}A${radius} ${radius} 0 1 1 ${point(0.5)}A${radius} ${radius} 0 1 1 ${point(0)}Z`
          : `M${w / 2} ${high / 2}L${point(from)}A${radius} ${radius} 0 ${share > 0.5 ? 1 : 0} 1 ${point(to)}Z`;
      const [x, y] = point((from + to) / 2, radius * 0.65).split(' ');
      return (
        <g key={at}>
          <path d={path} fill={colour(at)} stroke={look.back} strokeWidth={2}>
            <title>{`${labels[at]}: ${said(value)}`}</title>
          </path>
          {share > 0.05 && (
            <text x={x} y={y} dy="0.35em" textAnchor="middle" fontSize={13} fill="#ffffff">
              {Math.round(share * 100)}%
            </text>
          )}
        </g>
      );
    });
  } else {
    const ticks = ticksFor(shown.flatMap(({ values }) => values));
    const [low, top] = [ticks[0]!, ticks.at(-1)!];
    const left = Math.max(...ticks.map((tick) => said(tick).length)) * 7 + 12;
    const [first, last] = [18, high - 24];
    const y = (value: number) => last - ((value - low) / (top - low)) * (last - first);
    const slot = (w - left) / labels.length;
    // Names that do not fit are cut. Without room for that, only some of them are shown.
    const room = Math.floor((slot - 8) / 6.5);
    const longest = Math.max(...labels.map((one) => one.length));
    const isCut =
      longest > room && room >= 7 && labels.some((one) => !Number.isFinite(Number(one)));
    const every = isCut ? 1 : Math.ceil((longest * 6.5 + 8) / slot);
    const wide = Math.min(36, (slot * 0.7) / shown.length);
    drawn = (
      <>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={left} x2={w} y1={y(tick)} y2={y(tick)} stroke={look.line} />
            <text x={left - 8} y={y(tick)} dy="0.35em" textAnchor="end" {...letters}>
              {said(tick)}
            </text>
          </g>
        ))}
        {labels.map(
          (label, at) =>
            at % every === 0 && (
              <text
                key={at}
                x={left + slot * (at + 0.5)}
                y={high - 6}
                textAnchor="middle"
                {...letters}
              >
                {isCut && label.length > room ? `${label.slice(0, room - 1).trimEnd()}…` : label}
              </text>
            ),
        )}
        {type === 'bar' &&
          shown.map(({ name, values }, n) =>
            values.map((value, at) => {
              const x = left + slot * (at + 0.5) - (wide * shown.length) / 2 + wide * n;
              return (
                <g key={`${n}/${at}`}>
                  <path d={column(x + 1, y(0), y(value), wide - 2)} fill={colour(n)}>
                    <title>{`${name && `${name}, `}${labels[at]}: ${said(value)}`}</title>
                  </path>
                  {shown.length === 1 && slot > said(value).length * 8 && (
                    <text
                      x={x + wide / 2}
                      y={y(value) + (value < 0 ? 15 : -6)}
                      textAnchor="middle"
                      fontSize={12}
                      fill={look.text}
                    >
                      {said(value)}
                    </text>
                  )}
                </g>
              );
            }),
          )}
        {type === 'line' &&
          shown.map(({ name, values }, n) => {
            const at = (value: number, place: number) =>
              [left + slot * (place + 0.5), y(value)] as const;
            return (
              <g key={n} fill={colour(n)}>
                <polyline
                  points={values.map((value, place) => at(value, place).join(',')).join(' ')}
                  fill="none"
                  stroke={colour(n)}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {values.map((value, place) => (
                  <circle
                    key={place}
                    cx={at(value, place)[0]}
                    cy={at(value, place)[1]}
                    r={4.5}
                    stroke={look.back}
                    strokeWidth={2}
                  >
                    <title>{`${name && `${name}, `}${labels[place]}: ${said(value)}`}</title>
                  </circle>
                ))}
              </g>
            );
          })}
      </>
    );
  }
  return (
    <div className="slide-chart">
      <svg
        viewBox={`0 0 ${w} ${high}`}
        role="img"
        aria-label={labels
          .map((label, at) => `${label}: ${shown.map(({ values }) => values[at]).join(', ')}`)
          .join('; ')}
      >
        {drawn}
      </svg>
      {legend}
    </div>
  );
}

/** Where the picture of an artefact is, for the one who is signed in. */
type Source = (artefactId: string, pictureId: string) => string;
export const Source = createContext<Source>((artefactId, id) =>
  served(`/api/artefacts/${artefactId}/pictures/${id}`),
);
export const PicturesFrom = Source.Provider;

const placed = ({ x, y, w, h }: Pick<SlideBox, 'x' | 'y' | 'w' | 'h'>) => ({
  left: `${(x / slideSize.width) * 100}%`,
  top: `${(y / slideSize.height) * 100}%`,
  width: `${(w / slideSize.width) * 100}%`,
  height: `${(h / slideSize.height) * 100}%`,
});

/** A slide, as large as the place it is in. What is written on it can be replaced to edit it. */
export function SlideView(props: {
  artefactId: string;
  deck: Pick<Deck, 'theme' | 'own' | 'brand'>;
  slide: Slide;
  /** Gives another way to show a part, such as a field to write in. */
  edit?: (box: SlideBox) => ReactNode;
}) {
  const { artefactId, deck, slide, edit } = props;
  const look = lookOf(deck);
  const source = useContext(Source);
  const brand = deck.theme === 'brand' ? deck.brand : undefined;
  const places = brandPlaces(slide.layout);
  const inside = (box: SlideBox): ReactNode => {
    const { part, w, h } = box;
    const other = edit?.(box);
    if (other) return other;
    if (part === 'picture') {
      const { picture } = slide;
      if (!picture) return null;
      const src = source(artefactId, picture.id);
      return <img src={src} alt={picture.alt} draggable={false} />;
    }
    if (part === 'table') {
      return (
        <table>
          <tbody>
            {slide.table?.map((row, at) => (
              <tr key={at}>
                {row.map((cell, n) => (
                  <td key={n}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    if (part === 'chart') {
      return slide.chart && <Chart chart={slide.chart} look={look} w={w * 72} h={h * 72} />;
    }
    if (part === 'diagram') {
      const { diagram = '' } = slide;
      return <Diagram text={diagram} look={look} box={{ w: w * 72, h: h * 72 }} />;
    }
    return <SlideText text={slide[part] ?? ''} />;
  };
  return (
    <div
      className="slide"
      style={
        {
          background: look.back,
          color: look.text,
          fontFamily: fontStack(look.font),
          '--slide-line': look.line,
          '--slide-accent': look.accent,
        } as CSSProperties
      }
    >
      <div className={`slide-in on-${slide.layout}`}>
        {boxesOf(slide).map((box) => (
          <div
            key={box.part}
            className={`box-of in-${box.part} at-${box.align ?? 'top'}`}
            style={{
              ...placed(box),
              fontSize: points(
                box.part === 'table'
                  ? Math.max(9, Math.min(box.size, (box.h * 72) / (slide.table?.length || 1) / 2))
                  : box.size,
              ),
              ...(box.part === 'title' && { fontFamily: fontStack(look.headings) }),
              ...(box.bold && { fontWeight: 650 }),
              ...(box.italic && { fontStyle: 'italic' }),
              ...(box.quiet && { color: look.quiet }),
            }}
          >
            {inside(box)}
          </div>
        ))}
        {brand?.logo && (
          <img
            className={places.footer ? 'brand-logo' : 'brand-logo opening'}
            src={source(artefactId, brand.logo)}
            alt=""
            draggable={false}
            style={placed(places.logo)}
          />
        )}
        {brand?.footer && places.footer && (
          <div
            className="brand-line"
            style={{
              ...placed(places.footer),
              fontSize: points(places.footer.size),
              color: look.quiet,
            }}
          >
            {brand.footer}
          </div>
        )}
      </div>
    </div>
  );
}
