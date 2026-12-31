import type { Agent } from '@netro-runtime/contracts';
import type { WorkflowRun, WorkflowStepRun } from '@netrobot/api';
import {
  Background,
  Controls,
  type Edge,
  Handle,
  type Node,
  NodeChangeset,
  type NodeProps,
  Position,
  ReactFlow,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import { type DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  after,
  connect,
  drawn,
  end,
  fixed,
  isMoved,
  isReady,
  type Kind,
  loose,
  places,
  reaches,
  remove,
  settled,
  type Side,
  sidesOf,
  type Step,
} from './flow.js';
import { Icon } from './Icon.js';
import { words } from './words.js';
import { saying } from './Workflows.js';

export const start = 'start';
/** What is dragged from the list of steps. */
export const dragged = 'application/x-netrobot-step';

export const icons = {
  agent: 'profile',
  tool: 'plugins',
  approval: 'approvals',
  if: 'workflows',
} as const;

type Data = {
  kind: Kind | 'start' | 'end';
  title: string;
  text: string;
  warning?: string | undefined;
  state?: WorkflowStepRun['state'] | undefined;
  yes?: boolean | undefined;
};
type Box = Node<Data, 'box'>;

function Shape({ data, isConnectable }: NodeProps<Box>) {
  const { kind, title, text, warning, state } = data;
  const sides: Side[] = kind === 'end' ? [] : kind === 'if' ? ['yes', 'no'] : ['next'];
  return (
    <div className={`shape ${kind} ${state ?? ''}`}>
      {kind !== 'start' && (
        <Handle type="target" position={Position.Top} isConnectable={isConnectable} />
      )}
      <strong>
        {kind !== 'start' && kind !== 'end' && <Icon name={icons[kind]} />}
        {title}
        {state && state !== 'waiting' && state !== 'skipped' && (
          <span className="state">
            {state === 'doing' ? '…' : <Icon name={mark[state]} />}
            <span className="sr">{words.stepStates[state]}</span>
          </span>
        )}
      </strong>
      {text && <span className="text">{text}</span>}
      {warning && <span className="warning">{warning}</span>}
      {sides.map((side) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={Position.Bottom}
          className={side}
          isConnectable={isConnectable}
        />
      ))}
    </div>
  );
}
const mark = { done: 'tick', failed: 'close', asking: 'pause' } as const;
const types = { box: Shape };

/** What can be changed in the chart. Without it, the chart is only looked at. */
export interface Editing {
  chosen: string | undefined;
  choose(id: string | undefined): void;
  change(steps: Step[]): void;
  /** A new kind of step was dropped on a line, or somewhere else. */
  drop(kind: Kind, at: { x: number; y: number }, line?: { from: string; side: Side }): void;
}

interface ChartProps {
  agents: Agent[];
  steps?: Step[];
  run?: WorkflowRun;
  /** What sets it off. */
  startText?: string;
  editing?: Editing;
}

const lineId = (from: string, side: Side) => `${from}:${side}`;

/** The steps as a flow chart. With a run, it shows how far that went. */
export default function Chart(props: ChartProps) {
  const { agents, run, startText = '', editing } = props;
  const steps = useMemo(
    () => props.steps ?? drawn(run?.steps.map(({ step }) => step) ?? []),
    [props.steps, run],
  );
  const chosen = editing?.chosen;
  const isEdited = editing !== undefined;
  const flow = useRef<ReactFlowInstance<Box, Edge>>(undefined);

  const { boxes, lines } = useMemo(() => {
    const place = places(steps);
    const lost = isEdited ? loose(steps) : [];
    const box = (id: string, at: { x: number; y: number }, data: Data): Box => ({
      ...{ id, type: 'box', position: at, data, selected: chosen === id },
      ...{ deletable: false, draggable: false, origin: [0.5, 0] },
    });
    const boxes: Box[] = [
      box(start, place.start, { kind: 'start', title: words.flowStart, text: startText }),
      ...steps.map((step, at): Box => {
        const { state, yes } = run?.steps[at] ?? {};
        const warning = lost.includes(step.id)
          ? words.isLoose
          : isEdited && !isReady(step)
            ? words.isIncomplete
            : undefined;
        return {
          ...box(step.id, place.steps.get(step.id)!, {
            kind: step.type,
            title: `${at + 1}. ${words.shortKinds[step.type]}`,
            text: isReady(step) ? saying(step, agents) : '',
            ...{ warning, state, yes },
          }),
          deletable: isEdited,
          draggable: isEdited,
        };
      }),
      box(end, place.end, { kind: 'end', title: words.flowEnd, text: '' }),
    ];
    const passed = (at: number, side: Side) => {
      const { state, yes } = run?.steps[at] ?? {};
      return state === 'done' && (side === 'next' || (side === 'yes') === yes);
    };
    const line = (from: string, side: Side, to: string, went: boolean): Edge => ({
      ...{ id: lineId(from, side), source: from, sourceHandle: side, target: to },
      ...{ type: 'smoothstep', label: words.sides[side], deletable: isEdited && to !== end },
      className: went ? 'went' : '',
    });
    const lines = [
      line(start, 'next', steps[0]?.id ?? end, run !== undefined),
      ...steps.flatMap((step, at) =>
        sidesOf(step).map((side) => line(step.id, side, after(step, side), passed(at, side))),
      ),
    ];
    return { boxes, lines };
  }, [steps, run, agents, startText, isEdited, chosen]);

  // The chart measures each box, which has to be kept when the steps change.
  const [nodes, setNodes] = useState<Box[]>(boxes);
  const [seen, setSeen] = useState(boxes);
  if (seen !== boxes) {
    setSeen(boxes);
    setNodes((all) =>
      boxes.map((box) => {
        const measured = all.find(({ id }) => id === box.id)?.measured;
        return measured ? { ...box, measured } : box;
      }),
    );
  }
  // Moving a box by hand does not move the view.
  const shape = isMoved(steps)
    ? String(steps.length)
    : boxes.map(({ position: { x, y } }) => `${x},${y}`).join(' ');
  const isMeasured = nodes.every(({ measured }) => measured);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isMeasured) return;
    const show = () => void flow.current?.fitView(fit);
    const timer = setTimeout(show, 60);
    const watcher = new ResizeObserver(show);
    watcher.observe(frame.current!);
    return () => {
      clearTimeout(timer);
      watcher.disconnect();
    };
  }, [shape, isMeasured]);

  const changed = (changes: NodeChangeset<Box>) => {
    for (const change of changes) {
      if (change.type === 'select' && change.selected) editing?.choose(change.id);
    }
    // What is removed goes through the steps.
    const kept = new NodeChangeset<Box>();
    kept.add([...changes.getByType('position'), ...changes.getByType('dimensions')]);
    setNodes((all) => kept.applyTo(all));
  };
  const mayConnect = (from: string, to: string) =>
    from !== to && to !== start && !(from === start && to === end) && !reaches(steps, to, from);

  const drop = (event: DragEvent) => {
    const kind = event.dataTransfer.getData(dragged) as Kind;
    if (!kind || !flow.current) return;
    event.preventDefault();
    const on = document
      .elementsFromPoint(event.clientX, event.clientY)
      .map((part) => part.closest('.react-flow__edge')?.getAttribute('data-id'))
      .find((id) => id);
    const [from, side] = on?.split(':') ?? [];
    const at = flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    editing!.drop(kind, at, from ? { from, side: side as Side } : undefined);
  };
  const open = (id: string) => {
    const at = steps.findIndex((step) => step.id === id);
    const { step, chatId } = run?.steps[at] ?? {};
    if (step?.type === 'agent' && chatId) location.hash = `#/chat/${step.agentId}/${chatId}`;
  };

  return (
    <div
      ref={frame}
      className={editing ? 'chart' : 'chart seen'}
      role="region"
      aria-label={words.chartOf}
      {...(editing && {
        onDragOver: (event: DragEvent) => {
          if (event.dataTransfer.types.includes(dragged)) event.preventDefault();
        },
        onDrop: drop,
      })}
    >
      <ReactFlow<Box, Edge>
        nodes={nodes}
        edges={lines}
        nodeTypes={types}
        onInit={(made) => {
          flow.current = made;
        }}
        onNodesChange={changed}
        onNodeClick={(_, { id }) => (editing ? editing.choose(id) : open(id))}
        onPaneClick={() => editing?.choose(undefined)}
        onNodeDragStop={(_, moved) =>
          editing?.change(
            fixed(steps).map((step) =>
              step.id === moved.id ? { ...step, at: moved.position } : step,
            ),
          )
        }
        isValidConnection={({ source, target }) => mayConnect(source, target)}
        onConnect={({ source, sourceHandle, target }) => {
          if (!mayConnect(source, target)) return;
          editing?.change(
            source === start
              ? settled(steps, steps, target)
              : connect(steps, source, (sourceHandle ?? 'next') as Side, target),
          );
        }}
        onDelete={({ nodes: gone, edges }) => {
          if (gone.length > 0) {
            editing?.change(gone.reduce((left, { id }) => remove(left, id), steps));
            editing?.choose(undefined);
            return;
          }
          const cut = edges.filter(({ source }) => source !== start);
          if (cut.length === 0) return;
          editing?.change(
            cut.reduce(
              (left, { source, sourceHandle }) =>
                connect(left, source, (sourceHandle ?? 'next') as Side, end),
              steps,
            ),
          );
        }}
        deleteKeyCode={editing ? ['Backspace', 'Delete'] : null}
        nodesConnectable={isEdited}
        nodesDraggable={isEdited}
        elementsSelectable={isEdited}
        multiSelectionKeyCode={null}
        selectionKeyCode={null}
        // The page scrolls over a chart that is only looked at.
        zoomOnScroll={isEdited}
        preventScrolling={isEdited}
        fitView
        fitViewOptions={fit}
        minZoom={0.2}
        maxZoom={1.5}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
const fit = { padding: '24px', maxZoom: 1 } as const;
