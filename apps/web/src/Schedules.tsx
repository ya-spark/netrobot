import type { Agent } from '@netro-runtime/contracts';
import type { EventSettings, Schedule, WorkflowView } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { words } from './words.js';
import { served } from './base.js';

type Repeat = keyof typeof words.repeats;

const two = (value: string) => value.padStart(2, '0');

/** The time as the schedule keeps it. */
function toCron(repeat: Repeat, date: string, time: string, day: string, own: string): string {
  const [hour = '9', minute = '0'] = time.split(':');
  const at = `${Number(minute)} ${Number(hour)}`;
  if (repeat === 'once') return `${date}T${two(hour)}:${two(minute)}:00`;
  if (repeat === 'hourly') return `${Number(minute)} * * * *`;
  if (repeat === 'daily') return `${at} * * *`;
  if (repeat === 'weekdays') return `${at} * * 1-5`;
  if (repeat === 'weekly') return `${at} * * ${day}`;
  return own;
}

/** The other way, so that a saved schedule can be changed. */
function fromCron(cron: string) {
  const once = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(cron);
  if (once) return { repeat: 'once' as Repeat, date: once[1]!, time: once[2]!, day: '1' };
  const found = /^(\d+) (\d+|\*) \* \* (\*|1-5|[0-6])$/.exec(cron);
  const [, minute = '0', hour = '9', days = '*'] = found ?? [];
  const time = `${two(hour === '*' ? '9' : hour)}:${two(minute)}`;
  const repeat: Repeat = !found
    ? 'own'
    : hour === '*'
      ? 'hourly'
      : days === '*'
        ? 'daily'
        : days === '1-5'
          ? 'weekdays'
          : 'weekly';
  return { repeat, date: '', time, day: repeat === 'weekly' ? days : '1' };
}

const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const isEvent = (type: string): type is 'mail' | 'web' => type === 'mail' || type === 'web';

/** What another program needs to start this. The key cannot be shown again. */
const Access = ({ id, secret }: { id: string; secret: string }) => (
  <div className="notice" role="status">
    <p>{words.keyOnce}</p>
    <pre>{`POST ${location.origin}${served(`/api/hooks/${id}`)}\nAuthorization: Bearer ${secret}`}</pre>
  </div>
);

function ScheduleForm(props: {
  saved?: Schedule;
  agents: Agent[];
  workflows: WorkflowView[];
  reload(): Promise<void>;
}) {
  const { saved, agents, workflows, reload } = props;
  const rule = saved?.rule;
  const start = rule?.start.type === 'agent' ? rule.start : undefined;
  const on =
    rule && 'cron' in rule.on ? (rule.on as { cron: string; timeZone: string }) : undefined;
  const before = fromCron(on?.cron ?? '0 9 * * *');
  const [name, setName] = useState(rule?.name ?? '');
  /** The id of an agent, or of a workflow with "workflow:" in front. */
  const [who, setWho] = useState(
    rule?.start.type === 'workflow'
      ? `workflow:${rule.start.workflowId}`
      : (start?.agentId ?? agents[0]?.id ?? ''),
  );
  const workflowId = who.startsWith('workflow:') ? who.slice('workflow:'.length) : undefined;
  const [task, setTask] = useState(start?.text ?? '');
  const event = rule && isEvent(rule.on.type) ? rule.on : undefined;
  const settings =
    event && 'settings' in event ? (event.settings as unknown as EventSettings) : undefined;
  const [repeat, setRepeat] = useState<Repeat>((event?.type as Repeat) ?? before.repeat);
  const [readerId, setReaderId] = useState(settings?.agentId ?? agents[0]?.id ?? '');
  const [query, setQuery] = useState(settings?.query ?? 'in:inbox');
  const [only, setOnly] = useState(settings?.if ?? '');
  /** The address and key for another program, shown once. */
  const [access, setAccess] = useState<{ id: string; secret: string }>();
  const [date, setDate] = useState(before.date);
  const [time, setTime] = useState(before.time);
  const [day, setDay] = useState(before.day);
  const [own, setOwn] = useState(on?.cron ?? '0 9 1 * *');
  const [problem, setProblem] = useState<string>();
  const zone = on?.timeZone ?? here();

  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
      await reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  const put = async (paused: boolean, newKey = false) => {
    const saved = await call<{ id: string; key?: string }>('/api/schedules', 'PUT', {
      ...(newKey && { newKey }),
      ...(rule && { id: rule.id }),
      name,
      paused,
      on: isEvent(repeat)
        ? {
            type: repeat,
            settings: {
              agentId: workflowId ? readerId : who,
              if: only,
              ...(repeat === 'mail' && { query }),
            },
          }
        : { type: 'time', cron: toCron(repeat, date, time, day, own), timeZone: zone },
      start: workflowId
        ? { type: 'workflow', workflowId }
        : { type: 'agent', agentId: who, text: task },
    });
    if (saved.key) setAccess({ id: saved.id, secret: saved.key });
  };
  function save(event: FormEvent) {
    event.preventDefault();
    void work(async () => {
      await put(rule?.paused ?? false);
      if (!rule) {
        setName('');
        setTask('');
      }
    });
  }

  return (
    <Fold
      title={rule?.name ?? words.newSchedule}
      about={
        saved &&
        (rule!.paused
          ? words.heldBack
          : event
            ? words.repeats[event.type as Repeat]
            : words.nextRun(saved.next))
      }
    >
      <form onSubmit={save}>
        {start && saved?.chatId && (
          <p>
            <a href={`#/chat/${start.agentId}/${saved.chatId}`}>{words.seeChat}</a>
          </p>
        )}
        <div className="fields">
          <label>
            {words.scheduleName}
            <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {words.who}
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
              {workflows.map(({ workflow }) => (
                <option key={workflow.id} value={`workflow:${workflow.id}`}>
                  {words.runWorkflow(workflow.name)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {words.how}
            <select value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)}>
              {Object.entries(words.repeats).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {repeat === 'once' && (
            <label>
              {words.date}
              <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
          )}
          {repeat === 'weekly' && (
            <label>
              {words.day}
              <select value={day} onChange={(e) => setDay(e.target.value)}>
                {words.days.map((label, index) => (
                  <option key={label} value={String(index)}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {repeat === 'own' ? (
            <label>
              {words.cron}
              <input required value={own} onChange={(e) => setOwn(e.target.value)} />
            </label>
          ) : (
            !isEvent(repeat) && (
              <label>
                {repeat === 'hourly' ? words.minutePast : words.time}
                <input
                  type="time"
                  required
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </label>
            )
          )}
        </div>
        {!isEvent(repeat) && <p className="quiet">{words.zone(zone)}</p>}
        {isEvent(repeat) && (
          <>
            <p className="quiet">{words.eventNotes[repeat]}</p>
            <div className="fields">
              {workflowId && (
                <label>
                  {words.whoReads}
                  <select value={readerId} onChange={(e) => setReaderId(e.target.value)}>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {repeat === 'mail' && (
                <label>
                  {words.whichMail}
                  <input
                    required
                    maxLength={500}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
              )}
              <label>
                {words.onlyIf}
                <input
                  maxLength={1000}
                  placeholder={words.onlyIfSuch}
                  value={only}
                  onChange={(e) => setOnly(e.target.value)}
                />
              </label>
            </div>
          </>
        )}
        {!workflowId && (
          <label>
            {words.task}
            <textarea required rows={3} value={task} onChange={(e) => setTask(e.target.value)} />
          </label>
        )}

        <button type="submit">{saved ? words.save : words.create}</button>
        {rule && (
          <>
            <button type="button" onClick={() => void work(() => put(!rule.paused))}>
              {rule.paused ? words.resumeOne : words.pauseOne}
            </button>
            <button
              type="button"
              onClick={() => void work(() => call(`/api/schedules/${rule.id}/run`, 'POST'))}
            >
              {words.runNow}
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => void work(() => call(`/api/schedules/${rule.id}`, 'DELETE'))}
            >
              {words.forget}
            </button>
          </>
        )}
        {event?.type === 'web' && (
          <button type="button" onClick={() => void work(() => put(rule!.paused, true))}>
            {words.newKeyFor}
          </button>
        )}
        {access && <Access {...access} />}
        {saved && saved.runs.length > 0 && (
          <>
            <h3>{words.lastRuns}</h3>
            <ul className="runs">
              {saved.runs.map((run) => (
                <li key={run.id}>
                  {new Date(run.at).toLocaleString()}: {words.runs[run.state]}
                  {run.note && ` ${run.note}`}
                </li>
              ))}
            </ul>
          </>
        )}
        {problem && <p className="notice">{problem}</p>}
      </form>
    </Fold>
  );
}

export function Schedules({ agents }: { agents: Agent[] }) {
  const { value, problem, reload } = useLoaded<Schedule[]>('/api/schedules', 10_000);
  const flows = useLoaded<WorkflowView[]>('/api/workflows');
  const given = { agents, workflows: flows.value ?? [], reload };
  return (
    <section>
      <h1>{words.schedules}</h1>
      <p className="quiet">{words.schedulesNote}</p>
      {problem && <p className="notice">{problem}</p>}
      <ScheduleForm {...given} />
      {value && value.length > 0 && <h2>{words.yourSchedules}</h2>}
      {value?.map((saved) => (
        <ScheduleForm key={saved.rule.id} saved={saved} {...given} />
      ))}
    </section>
  );
}
