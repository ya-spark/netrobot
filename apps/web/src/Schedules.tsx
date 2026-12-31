import type { Agent, Page } from '@netro-runtime/contracts';
import type {
  EventSettings,
  Run,
  RunView,
  Schedule,
  ScheduledRun,
  Sender,
  WorkflowView,
} from '@netrobot/api';
import { type FormEvent, useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Icon } from './Icon.js';
import { Tabs } from './Tabs.js';
import { RunSteps } from './Workflows.js';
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
  const [alert, setAlert] = useState(saved?.alert ?? '');
  const owned = useLoaded<Sender[]>('/api/senders').value?.filter(({ state }) => state === 'owner');
  const channels = [...new Set([...(owned ?? []).map((one) => one.channelId), alert])];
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
  const [done, setDone] = useState(false);
  const zone = on?.timeZone ?? here();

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
  const put = async (paused: boolean, newKey = false) => {
    const saved = await call<{ id: string; key?: string }>('/api/schedules', 'PUT', {
      ...(newKey && { newKey }),
      ...(rule && { id: rule.id }),
      name,
      paused,
      alert: alert || null,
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
    return saved;
  };
  function save(event: FormEvent) {
    event.preventDefault();
    void work(async () => {
      const { id, key } = await put(rule?.paused ?? false);
      setDone(true);
      // The key is shown only here, so it stays in sight.
      if (!rule && !key) location.hash = `#/schedules/${id}`;
    });
  }

  return (
    <div className="card">
      <form onSubmit={save}>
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

        {channels.some(Boolean) ? (
          <label>
            {words.alert}
            <select value={alert} onChange={(e) => setAlert(e.target.value)}>
              <option value="">{words.noAlert}</option>
              {channels.filter(Boolean).map((id) => (
                <option key={id} value={id}>
                  {id[0]!.toUpperCase() + id.slice(1)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="quiet">{words.noChannels}</p>
        )}

        {/* Once it is made with a key, pressing again would make a second one. */}
        {!(access && !saved) && <button type="submit">{saved ? words.save : words.create}</button>}
        {event?.type === 'web' && (
          <button type="button" onClick={() => void work(() => put(rule!.paused, true))}>
            {words.newKeyFor}
          </button>
        )}
        {rule && (
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (!confirm(words.confirmDeleteSchedule(rule.name))) return;
              void work(async () => {
                await call(`/api/schedules/${rule.id}`, 'DELETE');
                location.hash = '#/schedules';
              });
            }}
          >
            {words.forget}
          </button>
        )}
        {done && <span role="status">{words.saved}</span>}
        {access && <Access {...access} />}
        {problem && <p className="notice">{problem}</p>}
      </form>
    </div>
  );
}

const looks = {
  started: 'dots',
  done: 'tick',
  retrying: 'again',
  failed: 'close',
  missed: 'pause',
} as const;

/** The result of a run, in a word with its sign. */
export const Result = ({ run }: { run: Run }) => (
  <span className={`result ${run.state}`}>
    <Icon name={looks[run.state]} /> {words.runs[run.state]}
  </span>
);

const short = (at: string) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function took(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes} min ${seconds % 60} s`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Where a run opens: its chat, or a page of its own if it has none. */
const placeOf = ({ id, chat }: Run) =>
  chat ? `#/chat/${chat.agentId}/${chat.chatId}` : `#/run/${id}`;

async function start(ruleId: string): Promise<void> {
  const { runId } = await call<{ runId: string }>(`/api/schedules/${ruleId}/run`, 'POST');
  const { run } = await call<RunView>(`/api/runs/${runId}`);
  location.hash = placeOf(run);
}

function RunNow({ ruleId, label }: { ruleId: string; label: string }) {
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setProblem(undefined);
          start(ruleId)
            .catch((error: Error) => setProblem(error.message))
            .finally(() => setBusy(false));
        }}
      >
        {label}
      </button>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

/** Above the chat of a run, and above its steps: which run this is, and how it went. */
export const RunBar = ({ run }: { run: ScheduledRun }) => (
  <div className="run-bar">
    <a href={`#/schedules/${run.ruleId}`}>{run.name || words.schedules}</a>
    <span className="quiet">{short(run.at)}</span>
    <Result run={run} />
    {run.ms !== undefined && <span className="quiet">{took(run.ms)}</span>}
    <span className="gap" />
    {run.name && <RunNow ruleId={run.ruleId} label={words.runAgain} />}
    {run.note && <p className="quiet">{run.note}</p>}
  </div>
);

/** A run without a chat: the steps of a workflow, or why nothing was done. */
export function RunScreen(props: { id: string; agents: Agent[]; reloadState(): Promise<void> }) {
  const { id, agents, reloadState } = props;
  const { value, problem } = useLoaded<RunView>(`/api/runs/${id}`, 3000);
  const unseen = value?.run.unseen;
  useEffect(() => {
    if (unseen) void call(`/api/runs/${id}/seen`, 'POST').then(reloadState);
  }, [id, unseen, reloadState]);
  if (!value) return <p className="quiet">{problem ?? words.loading}</p>;
  const { run, workflow } = value;
  return (
    <section>
      <h1>{run.name || words.schedules}</h1>
      <RunBar run={run} />
      {workflow ? (
        <div className="card">
          <RunSteps run={workflow} agents={agents} />
        </div>
      ) : (
        run.state !== 'missed' && <p className="quiet">{words.chatGone}</p>
      )}
    </section>
  );
}

function RunList({ saved }: { saved: Schedule }) {
  const path = `/api/schedules/${saved.rule.id}/runs`;
  const first = useLoaded<Page<Run>>(path, 5000);
  const [older, setOlder] = useState<Page<Run>>();
  // A run can move from the first page to the next while this is open.
  const newest = first.value?.items ?? [];
  const runs = [
    ...newest,
    ...(older?.items ?? []).filter(({ id }) => !newest.some((run) => run.id === id)),
  ];
  const next = older ? older.next : first.value?.next;
  const more = async () => {
    const page = await call<Page<Run>>(`${path}?after=${encodeURIComponent(next!)}`);
    setOlder({ ...page, items: [...(older?.items ?? newest), ...page.items] });
  };
  if (!first.value) return <p className="quiet">{first.problem ?? words.loading}</p>;
  if (runs.length === 0) return <p className="empty">{words.noRuns}</p>;
  return (
    <div className="card scroll">
      <table className="open-rows">
        <thead>
          <tr>
            <th>{words.ranAt}</th>
            <th>{words.outcome}</th>
            <th>{words.took}</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id} className={run.unseen ? 'unseen' : undefined}>
              <td>
                <a href={placeOf(run)}>{short(run.at)}</a>{' '}
                {run.unseen && <span className="badge">{words.isNew}</span>}
              </td>
              <td>
                <Result run={run} />
                {run.note && <span className="about">{run.note}</span>}
              </td>
              <td>{run.ms === undefined ? '' : took(run.ms)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {next && (
        <button type="button" onClick={() => void more()}>
          {words.moreRuns}
        </button>
      )}
    </div>
  );
}

function Rows(props: { all: Schedule[]; reload(): Promise<void> }) {
  const [problem, setProblem] = useState<string>();
  const turn = async ({ rule }: Schedule) => {
    setProblem(undefined);
    try {
      await call(`/api/schedules/${rule.id}/paused`, 'POST', { paused: !rule.paused });
      await props.reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  return (
    <>
      {problem && <p className="notice">{problem}</p>}
      <div className="card scroll">
        <table className="open-rows">
          <thead>
            <tr>
              <th>{words.schedule}</th>
              <th>{words.next}</th>
              <th>{words.lastRun}</th>
              <th>{words.switchedOn}</th>
            </tr>
          </thead>
          <tbody>
            {props.all.map((one) => (
              <tr key={one.rule.id} className={one.unseen ? 'unseen' : undefined}>
                <td>
                  <a href={`#/schedules/${one.rule.id}`}>{one.rule.name}</a>{' '}
                  {one.unseen > 0 && <span className="badge">{words.unseen(one.unseen)}</span>}
                </td>
                <td className="quiet">
                  {one.rule.paused
                    ? words.isOff
                    : isEvent(one.rule.on.type)
                      ? words.onEvent
                      : one.next
                        ? short(one.next)
                        : words.noNext}
                </td>
                <td>
                  {one.last ? (
                    <>
                      <Result run={one.last} />
                      <span className="about">{short(one.last.at)}</span>
                    </>
                  ) : (
                    <span className="quiet">{words.notRunYet}</span>
                  )}
                </td>
                <td>
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    aria-label={one.rule.name}
                    checked={!one.rule.paused}
                    onChange={() => void turn(one)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** The schedules, then one of them with its runs, and its settings on a second tab. */
export function Schedules(props: {
  agents: Agent[];
  id: string | undefined;
  tab: string | undefined;
  reloadState(): Promise<void>;
}) {
  const { agents, id, tab, reloadState } = props;
  const { value, problem, reload } = useLoaded<Schedule[]>('/api/schedules', 5000);
  const flows = useLoaded<WorkflowView[]>('/api/workflows');
  const given = { agents, workflows: flows.value ?? [], reload };
  if (id === 'new') {
    return (
      <section>
        <Back />
        <h1>{words.newSchedule}</h1>
        <p className="quiet">{words.schedulesNote}</p>
        {flows.value && <ScheduleForm {...given} />}
      </section>
    );
  }
  if (!value) return <p className="quiet">{problem ?? words.loading}</p>;
  if (id) {
    const saved = value.find(({ rule }) => rule.id === id);
    if (!saved) {
      return (
        <section>
          <Back />
          <p className="empty">{words.noSchedule}</p>
        </section>
      );
    }
    const now = tab === 'settings' ? tab : 'runs';
    return (
      <section>
        <Back />
        <div className="titled">
          <h1>{saved.rule.name}</h1>
          <RunNow ruleId={id} label={words.runNow} />
        </div>
        <Tabs
          screen={`schedules/${id}`}
          tabs={[
            ['runs', words.runsTab],
            ['settings', words.settingsTab],
          ]}
          now={now}
        />
        {now === 'runs' ? (
          <RunList key={id} saved={saved} />
        ) : (
          flows.value && <ScheduleForm key={id} saved={saved} {...given} />
        )}
      </section>
    );
  }
  return (
    <section>
      <div className="titled">
        <h1>{words.schedules}</h1>
        {value.some(({ unseen }) => unseen > 0) && (
          <button
            type="button"
            onClick={() =>
              void call('/api/runs/seen', 'POST').then(() => Promise.all([reload(), reloadState()]))
            }
          >
            {words.allSeen}
          </button>
        )}
        <a className="button" href="#/schedules/new">
          <Icon name="plus" /> {words.newSchedule}
        </a>
      </div>
      <p className="quiet">{words.schedulesNote}</p>
      {value.length === 0 ? (
        <p className="empty">{words.noSchedules}</p>
      ) : (
        <Rows all={value} reload={reload} />
      )}
    </section>
  );
}

const Back = () => (
  <a className="back" href="#/schedules">
    ‹ {words.schedules}
  </a>
);
