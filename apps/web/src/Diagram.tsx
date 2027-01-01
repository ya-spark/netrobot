import {
  diagramFrom,
  type DiagramMistake,
  type DiagramShape,
  diagramWords,
  type Flow,
  isMistake,
  type Timeline,
} from '@netrobot/api';
import { memo, type ReactNode } from 'react';
import { type Area, flowScene, letters, wide, wrapped } from './diagram-layout.js';
import { words } from './words.js';

/** The colours it is drawn with. They can be names from style.css. */
export interface DiagramLook {
  back: string;
  text: string;
  accent: string;
  quiet: string;
  line: string;
}

const mix = (colour: string, share: number, other: string) =>
  `color-mix(in srgb, ${colour} ${share}%, ${other})`;

/** Lines of words, around the middle of a place. */
function Words(props: {
  lines: string[];
  x: number;
  y: number;
  fill: string;
  size?: number;
  high?: number;
  /** How many of them are strong, and the rest is smaller. */
  heads?: number;
  anchor?: 'start' | 'middle' | 'end';
  weight?: number;
}) {
  const { lines, x, y, fill, size = letters.size, high = letters.line, heads = 0 } = props;
  const top = y - ((lines.length - 1) * high) / 2;
  return (
    <text textAnchor={props.anchor ?? 'middle'} fontSize={size} fill={fill}>
      {lines.map((line, at) => (
        <tspan
          key={at}
          x={x}
          y={top + at * high}
          dy="0.35em"
          fontSize={heads > 0 && at >= heads ? size - 1 : size}
          fontWeight={at < heads ? 650 : (props.weight ?? 450)}
        >
          {line}
        </tspan>
      ))}
    </text>
  );
}

function Shape({ shape, x, y, w, h, look }: Area & { shape: DiagramShape; look: DiagramLook }) {
  const colours = {
    fill: mix(look.accent, shape === 'question' ? 20 : 10, look.back),
    stroke: mix(look.accent, 75, look.back),
    strokeWidth: 1.3,
  };
  const [right, bottom] = [x + w, y + h];
  switch (shape) {
    case 'question':
      return (
        <path
          d={`M${x + w / 2} ${y}L${right} ${y + h / 2}L${x + w / 2} ${bottom}L${x} ${y + h / 2}Z`}
          strokeLinejoin="round"
          {...colours}
        />
      );
    case 'circle':
      return <circle cx={x + w / 2} cy={y + h / 2} r={w / 2} {...colours} />;
    case 'step':
      return (
        <path
          d={`M${x + 14} ${y}H${right - 14}L${right} ${y + h / 2}L${right - 14} ${bottom}H${x + 14}L${x} ${y + h / 2}Z`}
          strokeLinejoin="round"
          {...colours}
        />
      );
    case 'store':
      return (
        <g {...colours}>
          <path
            d={`M${x} ${y + 7}A${w / 2} 7 0 0 1 ${right} ${y + 7}V${bottom - 7}A${w / 2} 7 0 0 1 ${x} ${bottom - 7}Z`}
          />
          <path d={`M${x} ${y + 7}A${w / 2} 7 0 0 0 ${right} ${y + 7}`} fill="none" />
        </g>
      );
    default: {
      const round = shape === 'pill' ? Math.min(h / 2, 22) : shape === 'round' ? 12 : 5;
      return (
        <g {...colours}>
          <rect x={x} y={y} width={w} height={h} rx={round} />
          {shape === 'part' && (
            <path d={`M${x + 8} ${y}V${bottom}M${right - 8} ${y}V${bottom}`} fill="none" />
          )}
        </g>
      );
    }
  }
}

interface Drawn extends Area {
  drawn: ReactNode;
}

function flowDrawn(flow: Flow, look: DiagramLook): Drawn {
  const { nodes, lines, groups, ...area } = flowScene(flow);
  const inGroup = mix(look.text, 4, look.back);
  const strong = mix(look.text, 62, look.back);
  const drawn = (
    <>
      {groups.map(({ group, lines, x, y, w, h }) => (
        <g key={group.id}>
          <rect {...{ x, y, width: w, height: h, rx: 9 }} fill={inGroup} stroke={look.line} />
          <Words
            {...{ lines, x: x + 12, y: y + 16, anchor: 'start', weight: 600 }}
            size={letters.small}
            fill={look.quiet}
          />
        </g>
      ))}
      {lines.map(({ line, path, heads }, at) => (
        <g key={at}>
          <path
            d={path}
            fill="none"
            stroke={strong}
            strokeWidth={line.look === 'thick' ? 3 : 1.5}
            {...(line.look === 'dotted' && { strokeDasharray: '4 4' })}
          />
          {heads.map((head) => (
            <path key={head} d={head} fill={strong} />
          ))}
        </g>
      ))}
      {nodes.map(({ node, lines, heads, x, y, w, h }) => (
        <g key={node.id}>
          <Shape {...{ shape: node.shape, x, y, w, h, look }} />
          <Words
            {...{ lines, heads, x: x + w / 2, y: y + h / 2 + (node.shape === 'store' ? 4 : 0) }}
            fill={look.text}
          />
        </g>
      ))}
      {lines.map(
        ({ label, isInside }, at) =>
          label && (
            <g key={at}>
              <rect
                {...{ x: label.x, y: label.y, width: label.w, height: label.h, rx: 4 }}
                fill={isInside ? inGroup : look.back}
              />
              <Words
                {...{ lines: label.lines, x: label.x + label.w / 2, y: label.y + label.h / 2 }}
                {...{ size: letters.small, high: letters.smallLine }}
                fill={look.quiet}
              />
            </g>
          ),
      )}
    </>
  );
  return { ...area, drawn };
}

/** From left to right while that is readable, and else from top to bottom. */
function timelineDrawn({ title, times }: Timeline, look: DiagramLook): Drawn {
  const { size, line } = letters;
  const fill = mix(look.accent, 10, look.back);
  const head = title ? 34 : 0;
  const isLying = times.length <= 7;
  const all: ReactNode[] = [];
  const isNew = (at: number) => times[at]!.part !== '' && times[at]!.part !== times[at - 1]?.part;
  const card = (key: string, text: string, x: number, y: number, w: number) => {
    const lines = wrapped(text, w - 20, size - 1);
    const h = lines.length * (line - 1) + 12;
    all.push(
      <g key={key}>
        <rect {...{ x, y, width: w, height: h, rx: 6, fill }} />
        <Words
          {...{ lines, x: x + 10, y: y + h / 2, anchor: 'start', size: size - 1, high: line - 1 }}
          fill={look.text}
        />
      </g>,
    );
    return h;
  };
  let w: number;
  let h = 0;
  if (isLying) {
    const [column, gap] = [times.length > 5 ? 128 : 150, 12];
    w = Math.max(times.length * (column + gap) - gap, wide(title, 17) + 10);
    const parts = times.some(({ part }) => part !== '') ? 24 : 0;
    const names = times.map(({ when }) => wrapped(when, column - 8, size));
    const high = Math.max(...names.map((one) => one.length)) * line;
    const middle = head + parts + high + 16;
    all.push(
      <path
        key="line"
        d={`M0 ${middle}H${times.length * (column + gap) - gap}`}
        stroke={mix(look.accent, 45, look.back)}
        strokeWidth={2}
      />,
    );
    times.forEach(({ part, events }, at) => {
      const x = at * (column + gap);
      if (isNew(at)) {
        const count = times.slice(at).findIndex((one) => one.part !== part);
        const wideAs = (count === -1 ? times.length - at : count) * (column + gap) - gap;
        all.push(
          <g key={`part ${at}`}>
            <path d={`M${x} ${head + 20}H${x + wideAs}`} stroke={look.line} strokeWidth={1.5} />
            <Words
              {...{ x, y: head + 8, anchor: 'start', size: letters.small, weight: 600 }}
              lines={wrapped(part, wideAs, letters.small).slice(0, 1)}
              fill={look.quiet}
            />
          </g>,
        );
      }
      all.push(
        <g key={`time ${at}`}>
          <Words
            {...{ lines: names[at]!, x, anchor: 'start', weight: 650, fill: look.text }}
            y={middle - 12 - (names[at]!.length * line) / 2}
          />
          <circle cx={x + 6} cy={middle} r={6} fill={look.accent} stroke={look.back} />
        </g>,
      );
      let y = middle + 18;
      events.forEach((event, n) => (y += card(`${at}/${n}`, event, x, y, column) + 6));
      h = Math.max(h, y);
    });
  } else {
    const left = Math.min(150, Math.max(...times.map(({ when }) => wide(when, size) * 1.08)));
    const [middle, from, wideAs] = [left + 20, left + 42, 400];
    w = Math.max(from + wideAs, wide(title, 17) + 10);
    let y = head;
    const dots: ReactNode[] = [];
    times.forEach(({ part, when, events }, at) => {
      if (isNew(at)) {
        const lines = [part];
        all.push(
          <Words
            key={`part ${at}`}
            {...{ lines, x: from, y: y + 10, anchor: 'start', size: letters.small, weight: 600 }}
            fill={look.quiet}
          />,
        );
        y += 26;
      }
      const lines = wrapped(when, left, size);
      const top = y + 15;
      dots.push(
        <g key={`time ${at}`}>
          <Words
            {...{ lines, x: left, anchor: 'end', weight: 650, fill: look.text }}
            y={top + ((lines.length - 1) * line) / 2}
          />
          <circle cx={middle} cy={top} r={6} fill={look.accent} stroke={look.back} />
        </g>,
      );
      let end = y;
      events.forEach((event, n) => (end += card(`${at}/${n}`, event, from, end, wideAs) + 6));
      y = Math.max(end, y + lines.length * line + 8) + 8;
    });
    all.push(
      <path
        key="line"
        d={`M${middle} ${head + 6}V${y - 12}`}
        stroke={mix(look.accent, 45, look.back)}
        strokeWidth={2}
      />,
      ...dots,
    );
    h = y;
  }
  const drawn = (
    <>
      {title && (
        <Words
          {...{ lines: [title], x: 0, y: 12, anchor: 'start', size: 17, weight: 650 }}
          fill={look.text}
        />
      )}
      {all}
    </>
  );
  return { x: -2, y: -2, w: w + 4, h: h + 2, drawn };
}

const drawnFrom = (text: string, look: DiagramLook) => {
  const made = diagramFrom(text);
  if (isMistake(made)) return made;
  return made.kind === 'flow' ? flowDrawn(made, look) : timelineDrawn(made, look);
};

/** How large it is by itself. */
export function diagramSize(text: string): { w: number; h: number } {
  const plain = { back: '', text: '', accent: '', quiet: '', line: '' };
  const made = drawnFrom(text, plain);
  return 'message' in made ? { w: 300, h: 40 } : { w: made.w, h: made.h };
}

/** Larger than this, its letters would look odd beside other text. */
const most = 1.7;

/** A diagram from its text. With a box it fills that, and else it is as large as it needs to be. */
export const Diagram = memo(function Diagram(props: {
  text: string;
  look: DiagramLook;
  box?: { w: number; h: number };
}) {
  const { text, look, box } = props;
  const made = drawnFrom(text, look);
  if ('message' in made) return <Mistake mistake={made} />;
  const { x, y, w, h, drawn } = made;
  const scale = box && Math.min(box.w / w, box.h / h, most);
  const [wideAs, highAs] = box ? [box.w / scale!, box.h / scale!] : [w, h];
  const view = [x - (wideAs - w) / 2, y - (highAs - h) / 2, wideAs, highAs].map(
    (one) => Math.round(one * 10) / 10,
  );
  return (
    <svg
      className={box ? 'diagram fills' : 'diagram'}
      viewBox={view.join(' ')}
      {...(!box && { width: Math.ceil(w), height: Math.ceil(h) })}
      role="img"
      aria-label={diagramWords(text).replaceAll('\n', ', ')}
    >
      {drawn}
    </svg>
  );
});

export const Mistake = ({ mistake }: { mistake: DiagramMistake }) => (
  <p className="diagram-mistake">{words.diagramMistake(mistake.line, mistake.message)}</p>
);
