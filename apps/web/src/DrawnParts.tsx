import { diagramFrom, diagramWords, isMistake, type SlideChart } from '@netrobot/api';
import { mergeAttributes, Node } from '@tiptap/core';
import { type NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { lookIn, SheetBrand } from './Branded.js';
import { ChartNumbers, ChartType } from './ChartNumbers.js';
import { Diagram } from './Diagram.js';
import { DiagramText } from './DiagramText.js';
import { Icon } from './Icon.js';
import { Chart } from './SlideView.js';
import { words } from './words.js';

/** Opens the sheets, to choose the cells that the chosen chart shows. */
const Choose = createContext<(() => void) | undefined>(undefined);
export const FromSheet = Choose.Provider;

/** How large a chart in a document is drawn, before it takes the width of the page. */
const chartSize = { w: 600, h: 300 };

export const PaperChart = ({
  chart,
  look,
}: {
  chart: SlideChart;
  look: ReturnType<typeof lookIn>;
}) => (
  <div className="paper-chart">
    <Chart chart={chart} look={look} {...chartSize} />
  </div>
);

/** A drawing on the page. What it is made of is below it while it is chosen. */
function Drawn(props: NodeViewProps & { drawn: ReactNode; tools: ReactNode }) {
  const { drawn, tools, selected, editor, deleteNode } = props;
  return (
    <NodeViewWrapper className={selected ? 'drawn chosen' : 'drawn'}>
      <div className="drawn-itself" data-drag-handle="">
        {drawn}
      </div>
      {selected && editor.isEditable && (
        <div className="drawn-tools">
          {tools}
          <p className="slide-buttons">
            <button type="button" className="plain" onClick={deleteNode}>
              <Icon name="trash" /> {words.takeAway}
            </button>
          </p>
        </div>
      )}
    </NodeViewWrapper>
  );
}

function ChartPart(props: NodeViewProps) {
  const { node, updateAttributes } = props;
  const { chart, sheet, name } = node.attrs as { chart: SlideChart; sheet: string; name: string };
  const look = lookIn(useContext(SheetBrand));
  const fromSheet = useContext(Choose);
  const change = (chart: SlideChart) => updateAttributes({ chart });
  const choose = fromSheet && (
    <button type="button" onClick={fromSheet}>
      <Icon name="sheet" /> {words.fromSheet}
    </button>
  );
  return (
    <Drawn
      {...props}
      drawn={<PaperChart chart={chart} look={look} />}
      tools={
        sheet ? (
          <p className="slide-buttons">
            <ChartType type={chart.type} change={(type) => change({ ...chart, type })} />
            <span className="quiet">{name}</span>
            <a className="button" href={`#/artefacts/${sheet}`}>
              {words.openSheet}
            </a>
            <button
              type="button"
              title={words.stopFollowingNote}
              onClick={() => updateAttributes({ sheet: '', part: '', name: '' })}
            >
              {words.stopFollowing}
            </button>
            {choose}
          </p>
        ) : (
          <>
            <ChartNumbers chart={chart} change={change} />
            <p className="slide-buttons">{choose}</p>
          </>
        )
      }
    />
  );
}

function DiagramPart(props: NodeViewProps) {
  const text = String(props.node.attrs['text']);
  const look = lookIn(useContext(SheetBrand));
  // While something is half written, the last one that could be drawn stays.
  const [last, setLast] = useState(text);
  const isWrong = isMistake(diagramFrom(text));
  if (!isWrong && last !== text) setLast(text);
  const shown = props.selected ? last : text;
  return (
    <Drawn
      {...props}
      drawn={<Diagram text={shown} look={look} />}
      tools={<DiagramText text={text} change={(text) => props.updateAttributes({ text })} />}
    />
  );
}

const common = { group: 'block', atom: true, draggable: true } as const;

/** A chart as it was copied. One that is not whole is left out. */
function chartFrom(json: string | null): SlideChart | null {
  try {
    const chart = JSON.parse(json ?? '') as SlideChart;
    const isWhole = Array.isArray(chart.labels) && Array.isArray(chart.series);
    return isWhole && chart.series.every(({ values }) => Array.isArray(values)) ? chart : null;
  } catch {
    return null;
  }
}

/** A chart, with its own numbers or those of a sheet, which the server keeps as they are there. */
export const chartPart = Node.create({
  name: 'chart',
  ...common,
  addAttributes: () => {
    const attribute = (name: string) => ({
      default: '',
      parseHTML: (element: HTMLElement) => element.getAttribute(`data-${name}`) ?? '',
      renderHTML: (attrs: Record<string, unknown>) => ({ [`data-${name}`]: String(attrs[name]) }),
    });
    return {
      chart: {
        default: { type: 'bar', labels: [], series: [] },
        parseHTML: (element: HTMLElement) => chartFrom(element.getAttribute('data-chart')),
        renderHTML: ({ chart }) => ({ 'data-chart': JSON.stringify(chart) }),
      },
      sheet: attribute('sheet'),
      part: attribute('part'),
      name: attribute('name'),
    };
  },
  parseHTML: () => [
    {
      tag: 'div[data-chart]',
      getAttrs: (element) => (chartFrom(element.getAttribute('data-chart')) ? null : false),
    },
  ],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(ChartPart),
});

/** A diagram, which is kept as its text. */
export const diagramPart = Node.create({
  name: 'diagram',
  ...common,
  addAttributes: () => ({
    text: {
      default: '',
      parseHTML: (element) => element.getAttribute('data-diagram') ?? '',
      renderHTML: ({ text }) => ({ 'data-diagram': String(text) }),
    },
  }),
  parseHTML: () => [{ tag: 'div[data-diagram]' }],
  renderHTML: ({ HTMLAttributes, node }) => [
    'div',
    mergeAttributes(HTMLAttributes),
    diagramWords(String(node.attrs['text'])),
  ],
  addNodeView: () => ReactNodeViewRenderer(DiagramPart),
});
