import type { Agent } from '@netro-runtime/contracts';
import type { WorkflowRow, WorkflowRun, WorkflowStep } from '@netrobot/api';
import { lazy, Suspense } from 'react';
import { useLoaded } from './api.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

// The chart is large, and most screens do without it.
const Designer = lazy(() => import('./Designer.js'));
const Chart = lazy(() => import('./Chart.js'));

export const plain = (name: string) => name.replace(/[_-]+/g, ' ');

const looks = {
  waiting: 'schedules',
  doing: 'dots',
  asking: 'pause',
  done: 'tick',
  failed: 'close',
  skipped: 'close',
} as const;

/** One line for a step, such as "Ada: Sum up what came in". */
export function saying(step: WorkflowStep, agents: Agent[]): string {
  if (step.type === 'approval') return words.asksYou(step.text);
  if (step.type === 'if') {
    const { test } = step;
    return words.ifSo(
      test.by === 'agent'
        ? test.text
        : `${test.text} ${words.tests[test.is]} ${test.is === 'empty' ? '' : test.value}`.trim(),
    );
  }
  const who = agents.find(({ id }) => id === step.agentId)?.name ?? words.deletedAgent;
  return `${who}: ${step.type === 'tool' ? (step.tool ? words.usesTool(plain(step.tool)) : words.isIncomplete) : step.text || words.isIncomplete}`;
}

/** How far a run is, step by step. */
export function RunSteps(props: { run: WorkflowRun; agents: Agent[] }) {
  const { run, agents } = props;
  return (
    <ol className="run-steps">
      {run.steps.map(({ step, state, note, output, chatId, yes }, at) => (
        <li key={at} className={state}>
          <Icon name={looks[state]} />
          <span>
            {saying(step, agents)}{' '}
            <span className="quiet">
              {yes === undefined ? words.stepIs[state] : words.wentWay[yes ? 'yes' : 'no']}
            </span>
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
            {state === 'failed' && step.id && (
              <a href={`#/workflows/${run.workflowId}/step/${step.id}`}>{words.openStep}</a>
            )}
            {output && step.type !== 'approval' && step.type !== 'if' && (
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

/** A run on its chart, with what each step gave below. */
export const RunChart = (props: { run: WorkflowRun; agents: Agent[] }) => (
  <>
    <Suspense fallback={<p className="quiet">{words.loading}</p>}>
      <Chart {...props} />
    </Suspense>
    <div className="card">
      <RunSteps {...props} />
    </div>
  </>
);

function List() {
  const { value, problem } = useLoaded<WorkflowRow[]>('/api/workflows', 3000);
  return (
    <section>
      <div className="titled">
        <h1>{words.workflows}</h1>
        <a className="button" href="#/workflows/new">
          <Icon name="plus" /> {words.newWorkflow}
        </a>
      </div>
      <p className="quiet">{words.workflowsNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {value?.length === 0 && (
        <p className="empty">
          <Icon name="workflows" /> {words.noWorkflows}
        </p>
      )}
      {value && value.length > 0 && (
        <div className="card scroll">
          <table className="open-rows">
            <thead>
              <tr>
                <th>{words.workflowName}</th>
                <th>{words.stepsIn}</th>
                <th>{words.lastRun}</th>
              </tr>
            </thead>
            <tbody>
              {value.map(({ id, name, steps, isDraft, last }) => (
                <tr key={id}>
                  <td>
                    <a href={`#/workflows/${id}`}>{name}</a>{' '}
                    {isDraft && <span className="badge">{words.isDraft}</span>}
                  </td>
                  <td className="quiet">{steps}</td>
                  <td>
                    {last ? (
                      <a href={`#/workflows/${id}/run/${last.id}`}>
                        {words.runIs[last.state]}
                        <span className="about">{new Date(last.at).toLocaleString()}</span>
                      </a>
                    ) : (
                      <span className="quiet">{words.notRunYet}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** All workflows, or one of them as a chart. */
export function Workflows({ agents, path }: { agents: Agent[]; path: string[] }) {
  const [id, what, other] = path;
  if (!id) return <List />;
  return (
    <Suspense fallback={<p className="quiet">{words.loading}</p>}>
      <Designer
        key={id}
        id={id}
        runId={what === 'run' ? other : undefined}
        stepId={what === 'step' ? other : undefined}
        agents={agents}
      />
    </Suspense>
  );
}
