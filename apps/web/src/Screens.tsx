import type { Activity, Agent, Gateway, Page, PluginForm, Template } from '@netrobot/contracts';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Connections } from './Connections.js';
import { AgentCost, CostsCard } from './Costs.js';
import { Library, RemovePlugin } from './Library.js';
import { ImportAgent, ShareAgent } from './Packs.js';
import { Senders } from './Senders.js';
import { SharingCard } from './SharingCard.js';
import { DataCards } from './DataCard.js';
import { words } from './words.js';

const Problem = ({ text }: { text: string | undefined }) =>
  text ? (
    <p className="notice" role="alert">
      {text}
    </p>
  ) : null;

/** Runs something, and keeps what went wrong to show it. */
function useAct() {
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);
  const act = async (work: () => Promise<unknown>) => {
    setProblem(undefined);
    setDone(false);
    try {
      await work();
      setDone(true);
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  return { act, problem, done };
}

export function ActivityScreen({ agents }: { agents: Agent[] }) {
  const [filter, setFilter] = useState({
    agentId: '',
    pluginId: '',
    result: '',
    text: '',
    from: '',
    to: '',
  });
  const [after, setAfter] = useState<string>();
  const query = new URLSearchParams();
  const plugins = useLoaded<PluginForm[]>('/api/plugins');
  if (filter.agentId) query.set('agentId', filter.agentId);
  if (filter.pluginId) query.set('pluginId', filter.pluginId);
  if (filter.result) query.set('result', filter.result);
  if (filter.text) query.set('text', filter.text);
  // Whole days, in the user's own time.
  if (filter.from) query.set('since', new Date(`${filter.from}T00:00`).toISOString());
  if (filter.to) {
    const next = new Date(`${filter.to}T00:00`);
    next.setDate(next.getDate() + 1);
    query.set('until', next.toISOString());
  }
  if (after) query.set('after', after);
  const { value, problem } = useLoaded<Page<Activity>>(`/api/activity?${query}`, 5000);

  const change = (part: Partial<typeof filter>) => {
    setAfter(undefined);
    setFilter({ ...filter, ...part });
  };
  const who = ({ by }: Activity) =>
    by.type === 'user' ? words.byYou : (agents.find(({ id }) => id === by.id)?.name ?? by.id);
  const decided = ({ decidedBy }: Activity) => {
    if (decidedBy === 'default') return words.byDefault;
    if (decidedBy === 'no answer') return words.noAnswer;
    if ('userId' in decidedBy) return words.byYou;
    return <a href={`#/permissions/${decidedBy.ruleId}`}>{decidedBy.ruleText}</a>;
  };

  return (
    <section>
      <h1>{words.activity}</h1>
      <div className="filters">
        <input
          type="search"
          aria-label={words.search}
          placeholder={words.search}
          value={filter.text}
          onChange={(event) => change({ text: event.target.value })}
        />
        <select
          aria-label={words.who}
          value={filter.agentId}
          onChange={(event) => change({ agentId: event.target.value })}
        >
          <option value="">{words.anyAgent}</option>
          {agents.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label={words.plugin}
          value={filter.pluginId}
          onChange={(event) => change({ pluginId: event.target.value })}
        >
          <option value="">{words.anyPlugin}</option>
          {plugins.value?.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label={words.result}
          value={filter.result}
          onChange={(event) => change({ result: event.target.value })}
        >
          <option value="">{words.anyResult}</option>
          {Object.entries(words.results).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <label>
          {words.from}
          <input
            type="date"
            value={filter.from}
            onChange={(event) => change({ from: event.target.value })}
          />
        </label>
        <label>
          {words.to}
          <input
            type="date"
            value={filter.to}
            onChange={(event) => change({ to: event.target.value })}
          />
        </label>
      </div>
      <Problem text={problem} />
      {value?.items.length === 0 && <p className="quiet">{words.nothingYet}</p>}
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>{words.when}</th>
              <th>{words.who}</th>
              <th>{words.what}</th>
              <th>{words.result}</th>
              <th>{words.decidedBy}</th>
            </tr>
          </thead>
          <tbody>
            {value?.items.map((entry) => (
              <tr key={entry.id}>
                <td>{new Date(entry.at).toLocaleString()}</td>
                <td>{who(entry)}</td>
                <td>
                  <details>
                    <summary>{entry.summary}</summary>
                    <code>{entry.action}</code>
                  </details>
                </td>
                <td>{words.results[entry.result]}</td>
                <td>{decided(entry)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {value?.next && (
        <button type="button" onClick={() => setAfter(value.next)}>
          {words.more}
        </button>
      )}
    </section>
  );
}

interface Field {
  type?: string;
  title?: string;
  writeOnly?: boolean;
  default?: unknown;
  help?: string;
}

function PluginCard({ plugin, reload }: { plugin: PluginForm; reload(): Promise<void> }) {
  const fields = Object.entries(
    (plugin.settings?.schema as { properties?: Record<string, Field> } | undefined)?.properties ??
      {},
  );
  const [typed, setTyped] = useState<Record<string, string>>({});
  const { act, problem, done } = useAct();

  function save(event: FormEvent) {
    event.preventDefault();
    const values: Record<string, unknown> = { ...plugin.settings?.values };
    for (const [name, field] of fields) {
      const value = typed[name];
      if (value === undefined || (field.writeOnly && value === '')) continue;
      if (value === '') delete values[name];
      else values[name] = field.type === 'integer' ? Number(value) : value;
    }
    void act(async () => {
      await call(`/api/plugins/${plugin.id}/settings`, 'PUT', values);
      setTyped({});
      await reload();
    });
  }

  return (
    <article className="card">
      <h2>
        {plugin.name}{' '}
        <small>{words.state[plugin.state as keyof typeof words.state] ?? plugin.state}</small>
      </h2>
      <p>{plugin.description}</p>
      {(plugin.settings?.schema as { help?: string } | undefined)?.help && (
        <p className="quiet">{(plugin.settings!.schema as { help: string }).help}</p>
      )}
      <Problem text={plugin.problem} />
      {fields.length === 0 ? (
        <p className="quiet">{words.noSettings}</p>
      ) : (
        <form onSubmit={save}>
          {fields.map(([name, field]) => (
            <label key={name}>
              {field.title ?? name}
              <input
                type={field.writeOnly ? 'password' : field.type === 'integer' ? 'number' : 'text'}
                autoComplete="off"
                placeholder={
                  field.writeOnly
                    ? plugin.settings!.secrets[name]
                      ? words.keySet
                      : words.keyNotSet
                    : String(field.default ?? '')
                }
                value={
                  typed[name] ??
                  (field.writeOnly ? '' : String(plugin.settings!.values[name] ?? ''))
                }
                onChange={(event) => setTyped({ ...typed, [name]: event.target.value })}
              />
            </label>
          ))}
          <button type="submit">{words.save}</button>
          {done && <span role="status">{words.saved}</span>}
          <Problem text={problem} />
        </form>
      )}
      <RemovePlugin id={plugin.id} name={plugin.name} reload={reload} />
    </article>
  );
}

export function Plugins() {
  const { value, problem, reload } = useLoaded<PluginForm[]>('/api/plugins');
  return (
    <section>
      <h1>{words.plugins}</h1>
      <Problem text={problem} />
      <Connections />
      <h2>{words.installed}</h2>
      <Library reload={reload} />
      <Senders />
      {Object.entries(words.types).map(([type, label]) => {
        const found = value?.filter((plugin) => plugin.type === type) ?? [];
        return found.length === 0 ? null : (
          <section key={type}>
            <h3>{label}</h3>
            {found.map((plugin) => (
              <PluginCard key={plugin.id} plugin={plugin} reload={reload} />
            ))}
          </section>
        );
      })}
    </section>
  );
}

interface Choices {
  clearChatsAfterDays: number | null;
  clearActivityAfterDays: number | null;
}

export const notifying = () =>
  localStorage.getItem('notify') === 'yes' &&
  'Notification' in window &&
  Notification.permission === 'granted';

function SettingsForm({ saved }: { saved: Choices }) {
  const [chats, setChats] = useState(String(saved.clearChatsAfterDays ?? ''));
  const [activity, setActivity] = useState(String(saved.clearActivityAfterDays ?? ''));
  const [notify, setNotify] = useState(notifying);
  const { act, problem, done } = useAct();

  async function toggle(on: boolean) {
    if (on && (await Notification.requestPermission()) !== 'granted') {
      await act(() => Promise.reject(new Error(words.notifyRefused)));
      return;
    }
    localStorage.setItem('notify', on ? 'yes' : 'no');
    setNotify(on);
  }

  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void act(() =>
          call('/api/settings', 'PUT', {
            clearChatsAfterDays: chats ? Number(chats) : null,
            clearActivityAfterDays: activity ? Number(activity) : null,
          }),
        );
      }}
    >
      <label>
        {words.clearChats}
        <input type="number" min={1} value={chats} onChange={(e) => setChats(e.target.value)} />
      </label>
      <label>
        {words.clearActivity}
        <input
          type="number"
          min={1}
          value={activity}
          onChange={(e) => setActivity(e.target.value)}
        />
      </label>
      <p className="quiet">{words.blankKeeps}</p>
      <label className="check">
        <input type="checkbox" checked={notify} onChange={(e) => void toggle(e.target.checked)} />
        {words.notify}
      </label>
      <button type="submit">{words.save}</button>
      {done && <span role="status">{words.saved}</span>}
      <Problem text={problem} />
    </form>
  );
}

export function Settings({ agents }: { agents: Agent[] }) {
  const { value, problem } = useLoaded<Choices>('/api/settings');
  return (
    <section>
      <h1>{words.settings}</h1>
      <Problem text={problem} />
      <CostsCard agents={agents} />
      {value && <SettingsForm saved={value} />}
      <SharingCard />
      <DataCards />
    </section>
  );
}

/** What each starter agent uses, where it is already connected, and when it would work. */
const starters: Record<string, { tools: string[]; cron?: string; task?: string }> = {
  inbox: { tools: ['gmail'] },
  'job-search': { tools: ['web'], cron: '0 9 * * 1', task: words.jobSearchTask },
  'daily-briefing': { tools: ['gmail'], cron: '0 8 * * *', task: words.briefingTask },
};

export function AgentForm({ agent, reload }: { agent?: Agent; reload(): Promise<void> }) {
  const templates = useLoaded<Template[]>('/api/templates');
  const [templateId, setTemplateId] = useState('');
  const gateways = useLoaded<Gateway[]>('/api/gateways');
  const [linked, setLinked] = useState<string[]>(agent?.gatewayIds ?? []);
  const [fields, setFields] = useState({
    name: agent?.name ?? '',
    role: agent?.role ?? '',
    avatar: agent?.avatar ?? '',
    instructions: agent?.instructions ?? '',
  });
  const { act, problem, done } = useAct();

  function start(id: string) {
    setTemplateId(id);
    const uses = starters[id]?.tools ?? [];
    setLinked(
      (gateways.value ?? [])
        .filter(({ tools }) => tools.some(({ pluginId }) => uses.includes(pluginId)))
        .map((gateway) => gateway.id),
    );
    const found = templates.value?.find((template) => template.templateId === id);
    setFields({
      name: found?.name ?? '',
      role: found?.role ?? '',
      avatar: '',
      instructions: found?.instructions ?? '',
    });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void act(async () => {
      if (agent) {
        await call(`/api/agents/${agent.id}`, 'PATCH', { ...fields, gatewayIds: linked });
        await reload();
      } else {
        const made = await call<Agent>('/api/agents', 'POST', {
          ...fields,
          gatewayIds: linked,
          ...(templateId && { templateId }),
        });
        const { cron, task } = starters[templateId] ?? {};
        if (cron && task) {
          // Saved switched off, for the person to turn on.
          await call('/api/schedules', 'PUT', {
            name: made.name,
            paused: true,
            on: { type: 'time', cron, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
            start: { type: 'agent', agentId: made.id, text: task },
          });
        }
        await reload();
        location.hash = `#/chat/${made.id}`;
      }
    });
  }

  const field = (name: keyof typeof fields, label: string, long = false) => (
    <label>
      {label}
      {long ? (
        <textarea
          rows={8}
          value={fields[name]}
          onChange={(e) => setFields({ ...fields, [name]: e.target.value })}
        />
      ) : (
        <input
          required={name === 'name'}
          value={fields[name]}
          onChange={(e) => setFields({ ...fields, [name]: e.target.value })}
        />
      )}
    </label>
  );

  return (
    <section>
      <h1>{agent ? words.editAgent : words.newAgent}</h1>
      {agent && <AgentCost agentId={agent.id} />}
      <form className="card" onSubmit={save}>
        {!agent && (
          <label>
            {words.template}
            <select value={templateId} onChange={(event) => start(event.target.value)}>
              <option value="">{words.blank}</option>
              {templates.value?.map((template) => (
                <option key={template.templateId} value={template.templateId}>
                  {template.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {field('name', words.agentName)}
        {field('role', words.role)}
        {field('avatar', words.avatar)}
        {field('instructions', words.instructions, true)}
        <fieldset>
          <legend>{words.gateways}</legend>
          {gateways.value?.length === 0 && <p className="quiet">{words.noGateways}</p>}
          {gateways.value?.map(({ id, name }) => (
            <label key={id} className="check">
              <input
                type="checkbox"
                checked={linked.includes(id)}
                onChange={(event) =>
                  setLinked(
                    event.target.checked ? [...linked, id] : linked.filter((item) => item !== id),
                  )
                }
              />
              {name}
            </label>
          ))}
        </fieldset>
        <button type="submit">{agent ? words.save : words.create}</button>
        {agent && (
          <button
            type="button"
            onClick={() => {
              if (!confirm(words.confirmDelete(agent.name))) return;
              void act(async () => {
                await call(`/api/agents/${agent.id}`, 'DELETE');
                await reload();
                location.hash = '';
              });
            }}
          >
            {words.delete}
          </button>
        )}
        {done && <span role="status">{words.saved}</span>}
        <Problem text={problem} />
      </form>
      {agent ? <ShareAgent agentId={agent.id} /> : <ImportAgent reload={reload} />}
    </section>
  );
}
