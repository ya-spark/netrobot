import type { Agent } from '@netro-runtime/contracts';
import type { Schedule, WorkflowPage, WorkflowRun, WorkflowRunHead } from '@netrobot/api';
import { useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import Chart, { dragged, icons, start } from './Chart.js';
import {
  after,
  connect,
  drawn,
  end,
  fixed,
  fresh,
  insert,
  isMoved,
  isReady,
  type Kind,
  loose,
  remove,
  type Side,
  sidesOf,
  type Step,
  tidied,
} from './flow.js';
import { Fold } from './Fold.js';
import { Icon } from './Icon.js';
import { Problem, useAct } from './Screens.js';
import { StepFields } from './StepFields.js';
import { words } from './words.js';
import { RunChart, saying } from './Workflows.js';

interface Draft {
  name: string;
  steps: Step[];
}

/** What is not saved yet, for when the person looks at another screen and comes back. */
const unsaved = new Map<string, Draft>();

const kinds = Object.keys(words.shortKinds) as Kind[];

function AddSteps({ add }: { add(kind: Kind): void }) {
  return (
    <div className="add-steps">
      <h2>{words.addSteps}</h2>
      {kinds.map((kind) => (
        <button
          key={kind}
          type="button"
          draggable
          title={words.kindNotes[kind]}
          onClick={() => add(kind)}
          onDragStart={(event) => {
            event.dataTransfer.setData(dragged, kind);
            event.dataTransfer.effectAllowed = 'move';
          }}
        >
          <Icon name={icons[kind]} /> {words.shortKinds[kind]}
        </button>
      ))}
      <p className="quiet">{words.addStepsNote}</p>
    </div>
  );
}

const Runs = ({ id, runs, now }: { id: string; runs: WorkflowRunHead[]; now?: string }) => (
  <>
    <h2>{words.pastRuns}</h2>
    {runs.length === 0 && <p className="quiet">{words.notRunYet}</p>}
    <ul className="past-runs">
      {runs.map((run) => (
        <li key={run.id}>
          <a
            href={`#/workflows/${id}/run/${run.id}`}
            aria-current={run.id === now ? 'page' : undefined}
          >
            <span
              className={`badge ${run.state === 'done' ? 'good' : run.state === 'failed' ? 'bad' : ''}`}
            >
              {words.runIs[run.state]}
            </span>{' '}
            {new Date(run.at).toLocaleString()}
            <span className="about">{words.startedBy[run.from]}</span>
          </a>
        </li>
      ))}
    </ul>
  </>
);

/** One run, on the chart as it was then. */
function OneRun(props: { id: string; runId: string; page: WorkflowPage; agents: Agent[] }) {
  const { id, runId, page, agents } = props;
  const isOver = page.runs.find((run) => run.id === runId)?.state !== 'running';
  const { value, problem, reload } = useLoaded<WorkflowRun>(
    `/api/workflows/runs/${runId}`,
    isOver ? undefined : 1500,
  );
  return (
    <section className="wide">
      <a href={`#/workflows/${id}`}>{words.backToDesign}</a>
      <div className="titled">
        <h1>{value?.name ?? page.workflow.name}</h1>
        {value && <span className="badge">{words.runIs[value.state]}</span>}
        {value?.state === 'running' && (
          <button
            type="button"
            onClick={() =>
              void call(`/api/workflows/runs/${runId}/stop`, 'POST', {}).then(reload, reload)
            }
          >
            {words.stop}
          </button>
        )}
      </div>
      <Problem text={problem} />
      <div className="replay">
        <div>{value && <RunChart run={value} agents={agents} />}</div>
        <aside className="card">
          <Runs id={id} runs={page.runs} now={runId} />
        </aside>
      </div>
    </section>
  );
}

/** What it starts with, what sets it off, and the runs before. */
function StartPanel(props: {
  id: string | undefined;
  schedules: Schedule[];
  runs: WorkflowRunHead[];
  input: string;
  setInput(input: string): void;
}) {
  const { id, schedules, runs, input, setInput } = props;
  return (
    <>
      <h2>{words.start}</h2>
      <label>
        {words.startWith}
        <textarea rows={2} value={input} onChange={(event) => setInput(event.target.value)} />
        <span className="quiet">{words.startWithNote}</span>
      </label>
      <h2>{words.setsOff}</h2>
      <ul>
        <li>{words.byHand}</li>
        {schedules.map(({ rule }) => (
          <li key={rule.id}>
            <a href={`#/schedules/${rule.id}`}>{rule.name}</a>
            {rule.paused && <span className="quiet"> ({words.isOff})</span>}
          </li>
        ))}
      </ul>
      {id && (
        <>
          <a href="#/schedules/new">{words.addSchedule}</a>
          <Runs id={id} runs={runs} />
        </>
      )}
    </>
  );
}

function Editor(props: {
  id: string;
  page?: WorkflowPage;
  agents: Agent[];
  stepId?: string | undefined;
  reload(): Promise<void>;
}) {
  const { id, page, agents, reload } = props;
  const isNew = page === undefined;
  const saved = (): Draft => ({
    name: page?.workflow.name ?? '',
    steps: drawn(page?.workflow.steps ?? []),
  });
  const [draft, setDraft] = useState<Draft>(() => unsaved.get(id) ?? saved());
  const [dirty, setDirty] = useState(() => unsaved.has(id));
  // The link of a step that did not work opens it.
  const [chosen, setChosen] = useState<string | undefined>(props.stepId);
  /** What a run by hand starts with. It is no part of the workflow. */
  const [input, setInput] = useState('');
  // On a phone a chart is too small to draw in.
  const [isSmall] = useState(() => matchMedia('(width < 56rem)').matches);
  const [view, setView] = useState<'chart' | 'list'>(isSmall ? 'list' : 'chart');
  const schedules = useLoaded<Schedule[]>('/api/schedules');
  const { act, problem } = useAct();
  const { name, steps } = draft;

  const set = (next: Partial<Draft>) => {
    const now = { ...draft, ...next };
    unsaved.set(id, now);
    setDraft(now);
    setDirty(true);
  };
  const change = (step: Step) =>
    set({ steps: steps.map((one) => (one.id === step.id ? step : one)) });
  const drop = (step: Step) => {
    set({ steps: remove(steps, step.id) });
    setChosen(undefined);
  };
  const add = (kind: Kind, on?: { from: string; side: Side }) => {
    const step = fresh(kind, agents[0]?.id ?? '');
    // After the chosen step, or else before the end.
    const last = steps.findLast((one) => sidesOf(one).some((side) => after(one, side) === end));
    const from = steps.find((one) => one.id === chosen) ?? last;
    const sides = from ? sidesOf(from) : [];
    const side = sides.find((one) => from && after(from, one) === end) ?? sides[0];
    const line = on ?? (chosen !== start && from && side ? { from: from.id, side } : undefined);
    set({ steps: insert(steps, step, line?.from === start ? undefined : line) });
    setChosen(step.id);
  };
  const numbers = (some: Step[]) => some.map((step) => steps.indexOf(step) + 1).join(', ');

  // It can be saved and run all the same. A run stops at the first of these.
  const lost = loose(steps);
  const open = steps.filter((step) => !isReady(step));
  const isLost = steps.filter((step) => lost.includes(step.id));

  const save = async (): Promise<string> => {
    const kept = await call<{ id: string }>('/api/workflows', 'PUT', {
      ...(page && { id: page.workflow.id }),
      ...{ name, steps },
    });
    unsaved.delete(id);
    setDirty(false);
    await reload();
    return kept.id;
  };
  const run = () =>
    void act(async () => {
      const kept = dirty || isNew ? await save() : id;
      const { runId } = await call<{ runId: string }>(
        `/api/workflows/${kept}/run`,
        'POST',
        input.trim() ? { input } : {},
      );
      location.hash = `#/workflows/${kept}/run/${runId}`;
    });

  const mine = (schedules.value ?? []).filter(
    ({ rule }) => rule.start.type === 'workflow' && rule.start.workflowId === page?.workflow.id,
  );
  const step = steps.find((one) => one.id === chosen);
  const fields = (one: Step) => (
    <StepFields
      key={one.id}
      step={one}
      steps={steps}
      agents={agents}
      change={change}
      lead={(side, to) => set({ steps: connect(steps, one.id, side, to) })}
    />
  );
  const off = (one: Step) => (
    <button type="button" className="danger" onClick={() => drop(one)}>
      {words.stepOff(steps.indexOf(one) + 1)}
    </button>
  );
  const starts = (
    <StartPanel
      id={page?.workflow.id}
      schedules={mine}
      runs={page?.runs ?? []}
      input={input}
      setInput={setInput}
    />
  );
  return (
    <section className="designer">
      <a href="#/workflows">{words.allWorkflows}</a>
      <form
        className="titled"
        onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            const kept = await save();
            if (isNew) location.hash = `#/workflows/${kept}`;
          });
        }}
      >
        <input
          maxLength={60}
          aria-label={words.workflowName}
          placeholder={words.workflowName}
          value={name}
          onChange={(event) => set({ name: event.target.value })}
        />
        {dirty && <span className="quiet">{words.notSaved}</span>}
        <div className="views">
          {(['chart', 'list'] as const).map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={view === one}
              onClick={() => setView(one)}
            >
              {one === 'chart' ? words.asChart : words.asList}
            </button>
          ))}
        </div>
        {view === 'chart' && !isSmall && isMoved(steps) && (
          <button type="button" onClick={() => set({ steps: tidied(steps) })}>
            {words.tidyUp}
          </button>
        )}
        <button type="submit" disabled={!dirty}>
          {words.save}
        </button>
        <button type="button" className="primary" disabled={steps.length === 0} onClick={run}>
          <Icon name="play" /> {words.runIt}
        </button>
        {page && (
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (!confirm(words.confirmDelete(page.workflow.name))) return;
              void act(async () => {
                await call(`/api/workflows/${page.workflow.id}`, 'DELETE');
                unsaved.delete(id);
                location.hash = '#/workflows';
              });
            }}
          >
            {words.forget}
          </button>
        )}
      </form>
      <Problem text={problem} />
      {(open.length > 0 || isLost.length > 0) && (
        <p className="quiet draft">
          <span className="badge">{words.isDraft}</span>{' '}
          {open.length > 0 && words.stillOpen(numbers(open))}{' '}
          {isLost.length > 0 && words.looseSteps(numbers(isLost))}
        </p>
      )}
      {view === 'chart' && isSmall && <Chart agents={agents} steps={steps} />}
      {view === 'chart' && !isSmall && (
        <div className="drawing">
          <AddSteps add={add} />
          <Chart
            agents={agents}
            steps={steps}
            startText={mine.map(({ rule }) => rule.name).join(', ') || words.byHand}
            editing={{
              chosen,
              choose: setChosen,
              change: (next) => set({ steps: next }),
              drop: (kind, at, line) => {
                if (line || steps.length === 0) return add(kind, line);
                const made = { ...fresh(kind, agents[0]?.id ?? ''), at };
                set({ steps: [...fixed(steps), made] });
                setChosen(made.id);
              },
            }}
          />
          <aside className="card">
            {step ? (
              <>
                <h2>{words.stepTitle(steps.indexOf(step) + 1)}</h2>
                {fields(step)}
                {off(step)}
              </>
            ) : (
              <>
                {steps.length === 0 && <p className="notice">{words.startsHere}</p>}
                {starts}
              </>
            )}
          </aside>
        </div>
      )}
      {view === 'list' && (
        <>
          {steps.map((one, at) => (
            <Fold
              key={one.id}
              title={`${at + 1}. ${words.shortKinds[one.type]}`}
              about={isReady(one) ? saying(one, agents) : words.isIncomplete}
              open={one.id === chosen}
            >
              {fields(one)}
              {off(one)}
            </Fold>
          ))}
          <div className="add-steps">
            <h2>{words.addSteps}</h2>
            {kinds.map((kind) => (
              <button key={kind} type="button" onClick={() => add(kind)}>
                <Icon name={icons[kind]} /> {words.shortKinds[kind]}
              </button>
            ))}
          </div>
          <div className="card">{starts}</div>
        </>
      )}
    </section>
  );
}

/** One workflow: drawing it, or looking at one of its runs. */
export default function Designer(props: {
  id: string;
  runId: string | undefined;
  /** The step to open, if a link names one. */
  stepId?: string | undefined;
  agents: Agent[];
}) {
  const { id, runId, stepId, agents } = props;
  const isNew = id === 'new';
  const { value, problem, reload } = useLoaded<WorkflowPage>(
    isNew ? undefined : `/api/workflows/${id}`,
    3000,
  );
  useEffect(() => {
    // A run that has just begun is not in the list yet.
    if (runId) void reload();
  }, [runId, reload]);
  if (isNew) return <Editor id={id} agents={agents} reload={async () => undefined} />;
  if (!value) return <p className="quiet">{problem ?? words.loading}</p>;
  return runId ? (
    <OneRun key={runId} id={id} runId={runId} page={value} agents={agents} />
  ) : (
    <Editor key={stepId} id={id} page={value} agents={agents} stepId={stepId} reload={reload} />
  );
}
