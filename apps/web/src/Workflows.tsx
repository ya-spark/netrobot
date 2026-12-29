import type { Agent, Json } from '@netro-runtime/contracts';
import type { WorkflowRun, WorkflowStep, WorkflowView } from '@netrobot/api';
import { type FormEvent, type ReactNode, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

interface Tool {
  name: string;
  description: string;
  input: { properties?: { [name: string]: Field }; required?: string[] };
}
interface Field {
  type?: string | string[];
  description?: string;
}

type Kind = WorkflowStep['type'];
/** As it is typed. Each has a key of its own, so that moving a step keeps what is typed in it. */
type Draft = { key: number; step: WorkflowStep };

let keys = 0;
const draft = (step: WorkflowStep): Draft => ({ key: keys++, step });
const plain = (name: string) => name.replace(/[_-]+/g, ' ');

const looks = {
  waiting: 'schedules',
  doing: 'dots',
  asking: 'pause',
  done: 'tick',
  failed: 'close',
} as const;

/** One line for a step, such as "Ada: Sum up what came in". */
function saying(step: WorkflowStep, agents: Agent[]): string {
  if (step.type === 'approval') return words.asksYou(step.text);
  const who = agents.find(({ id }) => id === step.agentId)?.name ?? words.deletedAgent;
  return `${who}: ${step.type === 'tool' ? words.usesTool(plain(step.tool)) : step.text}`;
}

/** How far a run is, step by step. */
export function RunSteps(props: { run: WorkflowRun; agents: Agent[] }) {
  const { run, agents } = props;
  return (
    <ol className="run-steps">
      {run.steps.map(({ step, state, note, output, chatId }, at) => (
        <li key={at} className={state}>
          <Icon name={looks[state]} />
          <span>
            {saying(step, agents)} <span className="quiet">{words.stepIs[state]}</span>
            {chatId && step.type === 'agent' && (
              <>
                {' '}
                <a href={`#/chat/${step.agentId}/${chatId}`}>{words.openChat}</a>
              </>
            )}
            {state === 'asking' && (
              <>
                {' '}
                <a href="#/approvals">{words.needsApproval}</a>
              </>
            )}
            {note && <span className="about">{note}</span>}
            {output && step.type !== 'approval' && (
              <details>
                <summary>{words.whatItGave}</summary>
                <span className="said">{output}</span>
              </details>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function Run(props: { run: WorkflowRun; agents: Agent[]; reload(): Promise<void> }) {
  const { run, agents, reload } = props;
  return (
    <div className="now">
      <div className="task">
        <span>
          <b>{words.runIs[run.state]}</b>{' '}
          <span className="quiet">
            {words.startedBy[run.from]}, {new Date(run.at).toLocaleString()}
          </span>
        </span>
        {run.state === 'running' && (
          <button
            type="button"
            aria-label={words.stopTask(run.name)}
            onClick={() =>
              void call(`/api/workflows/runs/${run.id}/stop`, 'POST', {}).then(reload, reload)
            }
          >
            {words.stop}
          </button>
        )}
      </div>
      <RunSteps run={run} agents={agents} />
    </div>
  );
}

const isText = ({ type }: Field) => type === undefined || type === 'string';

/** What a tool is given. Text is typed as it is, and anything else as it is written in JSON. */
function ToolInput(props: {
  tool: Tool;
  input: { [name: string]: Json };
  change(input: { [name: string]: Json }): void;
}) {
  const { tool, input, change } = props;
  const set = (name: string, field: Field, typed: string) => {
    const { [name]: _, ...others } = input;
    if (typed === '') return change(others);
    let value: Json = typed;
    if (!isText(field)) {
      try {
        value = JSON.parse(typed) as Json;
      } catch {
        // Kept as typed. The tool says what is wrong with it.
      }
    }
    change({ ...others, [name]: value });
  };
  return Object.entries(tool.input.properties ?? {}).map(([name, field]) => {
    const value = input[name];
    return (
      <label key={name}>
        {plain(name)}
        {tool.input.required?.includes(name) ? '' : ` (${words.optional})`}
        <textarea
          rows={1}
          required={tool.input.required?.includes(name) ?? false}
          defaultValue={
            value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value)
          }
          onChange={(event) => set(name, field, event.target.value)}
        />
        {field.description && <span className="quiet">{field.description}</span>}
      </label>
    );
  });
}

function StepFields(props: {
  step: WorkflowStep;
  agents: Agent[];
  change(step: WorkflowStep): void;
}) {
  const { step, agents, change } = props;
  const agentId = step.type === 'approval' ? (agents[0]?.id ?? '') : step.agentId;
  const tools = useLoaded<Tool[]>(
    step.type === 'tool' ? `/api/agents/${agentId}/tools` : undefined,
  );
  const tool =
    step.type === 'tool' ? tools.value?.find(({ name }) => name === step.tool) : undefined;

  const become = (type: Kind) => {
    const text = step.type === 'tool' ? '' : step.text;
    if (type === 'agent') change({ type, agentId, text });
    if (type === 'approval') change({ type, text });
    if (type === 'tool') change({ type, agentId, tool: '', input: {} });
  };
  return (
    <>
      <div className="fields">
        <label>
          {words.stepKind}
          <select value={step.type} onChange={(event) => become(event.target.value as Kind)}>
            {Object.entries(words.stepKinds).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {step.type !== 'approval' && (
          <label>
            {words.who}
            <select
              value={agentId}
              onChange={(event) =>
                change(
                  step.type === 'tool'
                    ? { ...step, agentId: event.target.value, tool: '', input: {} }
                    : { ...step, agentId: event.target.value },
                )
              }
            >
              {agents.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {step.type === 'tool' && (
          <label>
            {words.tool}
            <select
              required
              value={step.tool}
              onChange={(event) => change({ ...step, tool: event.target.value, input: {} })}
            >
              <option value="">{words.chooseTool}</option>
              {step.tool && !tool && <option value={step.tool}>{plain(step.tool)}</option>}
              {tools.value?.map(({ name }) => (
                <option key={name} value={name}>
                  {plain(name)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {step.type === 'tool' && tools.value?.length === 0 && (
        <p className="quiet">{words.noToolsYet}</p>
      )}
      {step.type === 'tool' && tools.problem && <p className="notice">{tools.problem}</p>}
      {step.type === 'tool' && tool && (
        <>
          <p className="quiet">{tool.description.slice(0, 300)}</p>
          <ToolInput
            key={tool.name}
            tool={tool}
            input={step.input}
            change={(input) => change({ ...step, input })}
          />
        </>
      )}
      {step.type !== 'tool' && (
        <label>
          {step.type === 'agent' ? words.task : words.askYou}
          <textarea
            required
            rows={2}
            value={step.text}
            onChange={(event) => change({ ...step, text: event.target.value })}
          />
        </label>
      )}
    </>
  );
}

/** The steps of a workflow that is there already are out of the way until they are to be changed. */
const Maybe = ({ fold, children }: { fold: boolean; children: ReactNode }) =>
  fold ? (
    <details>
      <summary>{words.changeSteps}</summary>
      {children}
    </details>
  ) : (
    children
  );

function WorkflowForm(props: { saved?: WorkflowView; agents: Agent[]; reload(): Promise<void> }) {
  const { saved, agents, reload } = props;
  const workflow = saved?.workflow;
  const fresh = () => [draft({ type: 'agent', agentId: agents[0]?.id ?? '', text: '' })];
  const [name, setName] = useState(workflow?.name ?? '');
  const [steps, setSteps] = useState(() => workflow?.steps.map(draft) ?? fresh());
  const [input, setInput] = useState('');
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);

  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    setDone(false);
    try {
      await run();
      await reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    void work(async () => {
      await call('/api/workflows', 'PUT', {
        ...(workflow && { id: workflow.id }),
        name,
        steps: steps.map(({ step }) => step),
      });
      if (workflow) setDone(true);
      else {
        setName('');
        setSteps(fresh());
      }
    });
  };
  const swap = (at: number, to: number) => {
    const next = [...steps];
    [next[at], next[to]] = [next[to]!, next[at]!];
    setSteps(next);
  };
  const running = saved?.runs.some(({ state }) => state === 'running');

  return (
    <Fold
      title={workflow?.name ?? words.newWorkflow}
      about={workflow && (running ? words.runIs.running : words.stepCount(workflow.steps.length))}
    >
      {workflow && (
        <form
          className="start"
          onSubmit={(event) => {
            event.preventDefault();
            void work(async () => {
              await call(`/api/workflows/${workflow.id}/run`, 'POST', input ? { input } : {});
              setInput('');
            });
          }}
        >
          <label>
            {words.startWith}
            <textarea rows={1} value={input} onChange={(event) => setInput(event.target.value)} />
          </label>
          <button type="submit" className="primary">
            {words.runNow}
          </button>
        </form>
      )}
      {saved?.runs.slice(0, 1).map((run) => (
        <Run key={run.id} run={run} agents={agents} reload={reload} />
      ))}
      {saved && saved.runs.length > 1 && (
        <details>
          <summary>{words.before}</summary>
          {saved.runs.slice(1).map((run) => (
            <Run key={run.id} run={run} agents={agents} reload={reload} />
          ))}
        </details>
      )}
      <Maybe fold={workflow !== undefined}>
        <form onSubmit={save}>
          <label>
            {words.workflowName}
            <input
              required
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <p className="quiet">{words.passOn}</p>
          <ol className="steps">
            {steps.map(({ key, step }, at) => (
              <li key={key}>
                <fieldset>
                  <legend>{words.stepNumber(at + 1)}</legend>
                  <StepFields
                    step={step}
                    agents={agents}
                    change={(next) =>
                      setSteps((all) =>
                        all.map((one) => (one.key === key ? { key, step: next } : one)),
                      )
                    }
                  />
                  <div className="buttons">
                    <button
                      type="button"
                      className="plain"
                      aria-label={words.stepUp(at + 1)}
                      title={words.stepUp(at + 1)}
                      disabled={at === 0}
                      onClick={() => swap(at, at - 1)}
                    >
                      <Icon name="up" />
                    </button>
                    <button
                      type="button"
                      className="plain"
                      aria-label={words.stepDown(at + 1)}
                      title={words.stepDown(at + 1)}
                      disabled={at === steps.length - 1}
                      onClick={() => swap(at, at + 1)}
                    >
                      <Icon name="down" />
                    </button>
                    <button
                      type="button"
                      className="plain"
                      aria-label={words.stepOff(at + 1)}
                      title={words.stepOff(at + 1)}
                      disabled={steps.length === 1}
                      onClick={() => setSteps(steps.filter((one) => one.key !== key))}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                </fieldset>
              </li>
            ))}
          </ol>
          <button
            type="button"
            onClick={() =>
              setSteps([...steps, draft({ type: 'agent', agentId: agents[0]?.id ?? '', text: '' })])
            }
          >
            {words.addStep}
          </button>
          <button type="submit" className="primary">
            {workflow ? words.save : words.create}
          </button>
          {workflow && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (!confirm(words.confirmDelete(workflow.name))) return;
                void work(() => call(`/api/workflows/${workflow.id}`, 'DELETE'));
              }}
            >
              {words.forget}
            </button>
          )}
          {done && <span role="status">{words.saved}</span>}
        </form>
      </Maybe>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </Fold>
  );
}

export function Workflows({ agents }: { agents: Agent[] }) {
  const { value, problem, reload } = useLoaded<WorkflowView[]>('/api/workflows', 2000);
  return (
    <section className="workflows">
      <h1>{words.workflows}</h1>
      <p className="quiet">{words.workflowsNote}</p>
      {problem && <p className="notice">{problem}</p>}
      <WorkflowForm agents={agents} reload={reload} />
      {value && value.length > 0 && <h2>{words.yourWorkflows}</h2>}
      {value?.map((saved) => (
        <WorkflowForm key={saved.workflow.id} saved={saved} agents={agents} reload={reload} />
      ))}
    </section>
  );
}
