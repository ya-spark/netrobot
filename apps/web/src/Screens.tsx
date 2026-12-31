import { ChangePassword } from '@netro-auth/core/pages';
import type { Activity, Agent, Page, PluginForm, Template } from '@netro-runtime/contracts';
import type { ActivityEntry, GatewayView, LibraryView, Memories } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Avatar } from './Avatar.js';
import { ToolPacks } from './Connections.js';
import { AgentCost, CostsCard } from './Costs.js';
import { Fold } from './Fold.js';
import { Guide } from './Guide.js';
import { Icon } from './Icon.js';
import { Library, RemovePlugin } from './Library.js';
import { ImportAgent, ShareAgent } from './Packs.js';
import { Places, Senders } from './Senders.js';
import { SharingCard } from './SharingCard.js';
import { BackupCard, UpdateCard } from './DataCard.js';
import { Tabs } from './Tabs.js';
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

const looks: Record<Activity['result'], string> = { done: 'good', failed: 'bad', refused: '' };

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
  const { value, problem } = useLoaded<Page<ActivityEntry>>(`/api/activity?${query}`, 5000);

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
    if ('limit' in decidedBy) return decidedBy.limit;
    return <a href={`#/permissions/${decidedBy.ruleId}`}>{decidedBy.ruleText}</a>;
  };

  return (
    <section className="wide">
      <h1>{words.activity}</h1>
      <p className="quiet">{words.activityNote}</p>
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
      {value?.items.length === 0 && (
        <p className="empty">
          <Icon name="activity" /> {words.nothingYet}
        </p>
      )}
      {value && value.items.length > 0 && (
        <div className="scroll card">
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
                      {entry.chat && (
                        <a href={`#/chat/${entry.chat.agentId}/${entry.chat.chatId}`}>
                          {words.openItsChat}
                        </a>
                      )}{' '}
                      <code>{entry.action}</code>
                    </details>
                  </td>
                  <td>
                    <span className={`badge ${looks[entry.result]}`}>
                      {words.results[entry.result]}
                    </span>
                  </td>
                  <td>{decided(entry)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
      else if (field.type === 'boolean') values[name] = value === 'true';
      else values[name] = field.type === 'integer' ? Number(value) : value;
    }
    void act(async () => {
      await call(`/api/plugins/${plugin.id}/settings`, 'PUT', values);
      setTyped({});
      await reload();
    });
  }

  return (
    <Fold
      title={
        <>
          {plugin.name}
          <span
            className={`badge ${plugin.state === 'active' ? 'good' : plugin.state === 'failed' ? 'bad' : ''}`}
          >
            {words.state[plugin.state as keyof typeof words.state] ?? plugin.state}
          </span>
        </>
      }
      about={
        plugin.added
          ? `${plugin.description} (${words.versionNow(plugin.version)})`
          : plugin.description
      }
      open={plugin.problem !== undefined}
    >
      {(plugin.settings?.schema as { help?: string } | undefined)?.help && (
        <p className="quiet">{(plugin.settings!.schema as { help: string }).help}</p>
      )}
      <Guide pluginId={plugin.id} />
      <Problem text={plugin.problem} />
      {fields.length === 0 ? (
        <p className="quiet">{words.noSettings}</p>
      ) : (
        <form onSubmit={save}>
          {fields.map(([name, field]) =>
            field.type === 'boolean' ? (
              <label key={name} className="check">
                <input
                  type="checkbox"
                  checked={
                    typed[name] === undefined
                      ? Boolean(plugin.settings!.values[name] ?? field.default)
                      : typed[name] === 'true'
                  }
                  onChange={(event) => setTyped({ ...typed, [name]: String(event.target.checked) })}
                />
                {field.title ?? name}
              </label>
            ) : (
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
                {field.help?.startsWith('https://') && (
                  <a href={field.help} target="_blank" rel="noreferrer">
                    {words.whereToGet}
                  </a>
                )}
              </label>
            ),
          )}
          <button type="submit">{words.save}</button>
          {done && <span role="status">{words.saved}</span>}
          <Problem text={problem} />
        </form>
      )}
      <RemovePlugin id={plugin.id} name={plugin.name} reload={reload} />
    </Fold>
  );
}

/** Tool packs, a tab for each other type of plugin, and one to add more. */
const tabs: [string, string][] = [
  ['tools', words.toolPacks],
  ['models', words.types.models],
  ['channels', words.types.channels],
  ['memory', words.types.memory],
  ['automation', words.types.automation],
  ['safety', words.types.safety],
  ['agents', words.types.agents],
  ['framework', words.types.framework],
  ['accounts', words.types.accounts],
  ['add', words.addPlugin],
];

export function Plugins({ agents, tab }: { agents: Agent[]; tab?: string | undefined }) {
  const { value, problem, reload } = useLoaded<PluginForm[]>('/api/plugins');
  const now = tabs.some(([id]) => id === tab) ? tab! : 'tools';
  return (
    <section>
      <h1>{words.plugins}</h1>
      <Tabs screen="plugins" tabs={tabs} now={now} />
      <Problem text={problem} />
      {now === 'tools' && <ToolPacks reload={reload} />}
      {now === 'channels' && (
        <>
          <Senders />
          <Places agents={agents} />
        </>
      )}
      {now === 'add' && <Library reload={reload} />}
      {now === 'tools' && <h2>{words.madeBy}</h2>}
      {value
        // Tool packs are listed above with their tools, not a second time as plugins.
        ?.filter(({ type }) => type === (now === 'tools' ? 'gateways' : now))
        .map((plugin) => (
          <PluginCard key={plugin.id} plugin={plugin} reload={reload} />
        ))}
      {now === 'framework' && (
        <div className="card">
          <h2>
            {words.netroflow} <span className="badge">{words.underDevelopment}</span>
          </h2>
          <p className="quiet">{words.netroflowAbout}</p>
        </div>
      )}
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

const parts: [string, string][] = [
  ['general', words.general],
  ['costs', words.costs],
  ['devices', words.otherDevices],
  ['password', words.password],
  ['backups', words.backups],
  ['updates', words.updates],
];

export function Settings({ agents, tab }: { agents: Agent[]; tab?: string | undefined }) {
  const { value, problem } = useLoaded<Choices>('/api/settings');
  const now = parts.some(([id]) => id === tab) ? tab! : 'general';
  return (
    <section>
      <h1>{words.settings}</h1>
      <Tabs screen="settings" tabs={parts} now={now} />
      <Problem text={problem} />
      {now === 'general' && value && <SettingsForm saved={value} />}
      {now === 'costs' && <CostsCard agents={agents} />}
      {now === 'devices' && <SharingCard />}
      {now === 'password' && <ChangePassword recovery={words.keepCode} />}
      {now === 'backups' && <BackupCard />}
      {now === 'updates' && <UpdateCard />}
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
  const gateways = useLoaded<GatewayView[]>('/api/gateways');
  const [linked, setLinked] = useState<string[]>(agent?.gatewayIds ?? []);
  const libraries = useLoaded<LibraryView[]>('/api/libraries');
  // Until the person ticks something, show what it can use now.
  const [ticked, setTicked] = useState<string[]>();
  const usable =
    ticked ??
    (libraries.value ?? [])
      .filter(({ agentIds }) => agent && agentIds.includes(agent.id))
      .map(({ id }) => id);
  const give = async (agentId: string) => {
    if (ticked === undefined) return;
    await call(`/api/agents/${agentId}/libraries`, 'PUT', { libraryIds: ticked });
    await libraries.reload();
    setTicked(undefined);
  };
  const [fields, setFields] = useState({
    name: agent?.name ?? '',
    role: agent?.role ?? '',
    avatar: agent?.avatar ?? '',
    instructions: agent?.instructions ?? '',
  });
  const memories = useLoaded<Memories>('/api/memories');
  const [remembers, setRemembers] = useState<string[]>(agent?.memoryIds ?? ['own', 'shared']);
  const { act, problem, done } = useAct();

  function start(id: string) {
    setTemplateId(id);
    const uses = starters[id]?.tools ?? [];
    // The first gateway with each of them. The default one comes first.
    const having = uses.map((use) =>
      gateways.value?.find(({ tools }) => tools.some(({ pluginId }) => pluginId === use)),
    );
    setLinked([...new Set(having.flatMap((gateway) => gateway?.id ?? []))]);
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
        await call(`/api/agents/${agent.id}`, 'PATCH', {
          ...fields,
          gatewayIds: linked,
          memoryIds: remembers,
        });
        await give(agent.id);
        await reload();
      } else {
        const made = await call<Agent>('/api/agents', 'POST', {
          ...fields,
          gatewayIds: linked,
          memoryIds: remembers,
          ...(templateId && { templateId }),
        });
        await give(made.id);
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
      {agent ? (
        <div className="titled">
          <Avatar agent={agent} />
          <h1>{agent.name}</h1>
          <a className="button" href={`#/chat/${agent.id}`}>
            {words.openChat}
          </a>
        </div>
      ) : (
        <h1>{words.newAgent}</h1>
      )}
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
        <div className="fields">
          {field('name', words.agentName)}
          {field('role', words.role)}
          {field('avatar', words.avatar)}
        </div>
        {field('instructions', words.instructions, true)}
        <fieldset>
          <legend>{words.agentGateways}</legend>
          <p className="quiet">
            {words.agentGatewaysNote} <a href="#/gateways">{words.openGateways}</a>
          </p>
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
        <fieldset>
          <legend>{words.memories}</legend>
          <p className="quiet">{words.memoriesNote}</p>
          {[
            { id: 'own', name: words.ownMemory },
            ...(memories.value?.places ?? []).filter(({ id }) => id !== agent?.id),
          ].map(({ id, name }) => (
            <label key={id} className="check">
              <input
                type="checkbox"
                checked={remembers.includes(id)}
                onChange={(event) =>
                  setRemembers(
                    event.target.checked
                      ? [...remembers, id]
                      : remembers.filter((item) => item !== id),
                  )
                }
              />
              {name}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{words.libraries}</legend>
          {libraries.value?.length === 0 && <p className="quiet">{words.noLibraries}</p>}
          {libraries.value?.map(({ id, name }) => (
            <label key={id} className="check">
              <input
                type="checkbox"
                checked={usable.includes(id)}
                onChange={(event) =>
                  setTicked(
                    event.target.checked ? [...usable, id] : usable.filter((item) => item !== id),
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
            className="danger"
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
