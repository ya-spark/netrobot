import type { Agent, Task } from '@netro-runtime/contracts';
import type { WorkflowRun } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Avatar } from './Avatar.js';
import { Icon } from './Icon.js';
import { Steps } from './Trail.js';
import { words } from './words.js';
import { Run } from './Workflows.js';

/** How many of the tasks that ended are in sight. */
const mostEnded = 5;

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

function About({ task }: { task: Task }) {
  const { job, at, outcome } = task;
  return (
    <span className="quiet">
      {outcome && `${words.taskEnded[outcome]}. `}
      {words.askedBy[job.from.type]}, {new Date(at).toLocaleString()}.{' '}
      <a href={`#/chat/${job.agentId}/${job.chatId}`}>{words.openChat}</a>
    </span>
  );
}

/** What one agent does now, what is on its list, and what it did last. */
function AgentTasks(props: { agent: Agent; tasks: Task[]; reload(): Promise<void> }) {
  const { agent, tasks, reload } = props;
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();
  const ended = tasks.filter(({ outcome }) => outcome !== undefined).slice(0, mostEnded);
  const listed = tasks.filter(({ status, trail }) => status === 'queued' && !trail);
  const begun = tasks.filter((task) => !task.outcome && !listed.includes(task));
  const working = begun.some(({ status }) => status === 'running' || status === 'queued');
  const state = working ? 'working' : begun.length > 0 ? 'asking' : 'free';

  const act = async (work: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await work();
      await reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  const stop = ({ job }: Task) => act(() => call(`/api/jobs/${job.id}/stop`, 'POST', {}));
  const move = ({ job }: Task, before?: Task) =>
    act(() => call(`/api/tasks/${job.id}/move`, 'POST', before ? { before: before.job.id } : {}));
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    void act(async () => {
      await call(`/api/agents/${agent.id}/messages`, 'POST', { text });
      setText('');
    });
  };

  return (
    <div className="card tasks">
      <h2>
        <Avatar agent={agent} speaking={working} /> {agent.name}{' '}
        <span className={`badge ${{ working: 'good', asking: 'bad', free: '' }[state]}`}>
          {words.agentIs[state]}
        </span>
      </h2>
      {begun.map((task) => (
        <div key={task.job.id} className="now">
          <div className="task">
            <span>
              <b>{task.text}</b>
              <About task={task} />
            </span>
            <button
              type="button"
              aria-label={words.stopTask(short(task.text))}
              onClick={() => void stop(task)}
            >
              {words.stop}
            </button>
          </div>
          {task.status === 'waiting' && <a href="#/approvals">{words.needsApproval}</a>}
          {task.status === 'paused' && <p>{words.needsYou}</p>}
          {task.trail && task.trail.steps.length > 0 && (
            <div className="trail">
              <Steps trail={task.trail} />
            </div>
          )}
        </div>
      ))}
      {listed.length > 0 && <h3>{words.next}</h3>}
      <ol className="list">
        {listed.map((task, at) => {
          const name = short(task.text);
          return (
            <li key={task.job.id} className="task">
              <span>
                {task.text}
                <About task={task} />
              </span>
              <button
                type="button"
                className="plain"
                aria-label={words.sooner(name)}
                title={words.sooner(name)}
                disabled={at === 0}
                onClick={() => void move(task, listed[at - 1])}
              >
                <Icon name="up" />
              </button>
              <button
                type="button"
                className="plain"
                aria-label={words.later(name)}
                title={words.later(name)}
                disabled={at === listed.length - 1}
                onClick={() => void move(task, listed[at + 2])}
              >
                <Icon name="down" />
              </button>
              <button
                type="button"
                className="plain"
                aria-label={words.takeOff(name)}
                title={words.takeOff(name)}
                onClick={() => void stop(task)}
              >
                <Icon name="close" />
              </button>
            </li>
          );
        })}
      </ol>
      <form onSubmit={add} className="add-task">
        <input
          aria-label={words.addTaskFor(agent.name)}
          placeholder={words.addTaskFor(agent.name)}
          value={text}
          disabled={!agent.model}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" disabled={!text.trim()}>
          {words.addTask}
        </button>
      </form>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {ended.length > 0 && (
        <details>
          <summary>{words.before}</summary>
          <ul className="list">
            {ended.map((task) => (
              <li key={task.job.id} className="task">
                <span>
                  {task.text}
                  <About task={task} />
                  {task.result && <span className="said">{task.result}</span>}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Every agent, with its list. It is looked up often enough to show each step as it is taken. */
export function Tasks({ agents }: { agents: Agent[] }) {
  const { value, problem, reload } = useLoaded<Task[]>('/api/tasks', 1500);
  const flows = useLoaded<WorkflowRun[]>('/api/workflows/active', 1500);
  return (
    <section>
      <h1>{words.tasks}</h1>
      <p className="quiet">{words.tasksNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {flows.value?.map((run) => (
        <div key={run.id} className="card tasks">
          <h2>{words.runWorkflow(run.name)}</h2>
          <Run run={run} agents={agents} reload={flows.reload} />
        </div>
      ))}
      {value &&
        agents.map((agent) => (
          <AgentTasks
            key={agent.id}
            agent={agent}
            tasks={value.filter(({ job }) => job.agentId === agent.id)}
            reload={reload}
          />
        ))}
    </section>
  );
}
