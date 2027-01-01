import { ChangePassword } from '@netro-auth/core/pages';
import type { Activity, Agent, Page, PluginForm } from '@netro-runtime/contracts';
import type { ActivityEntry } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { ToolPacks } from './Connections.js';
import { CostsCard } from './Costs.js';
import { Fold } from './Fold.js';
import { Guide } from './Guide.js';
import { Icon } from './Icon.js';
import { Library, RemovePlugin } from './Library.js';
import { Catalogue } from './NewAgent.js';
import { Places, Senders } from './Senders.js';
import { Brands } from './Brands.js';
import { SharingCard } from './SharingCard.js';
import { BackupCard, UpdateCard } from './DataCard.js';
import { Tabs } from './Tabs.js';
import { Users } from './Users.js';
import { words } from './words.js';

export const Problem = ({ text }: { text: string | undefined }) =>
  text ? (
    <p className="notice" role="alert">
      {text}
    </p>
  ) : null;

/** Runs something, and keeps what went wrong to show it. */
export function useAct() {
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
  const who = ({ by, person }: ActivityEntry) =>
    by.type === 'user'
      ? (person ?? words.byYou)
      : (agents.find(({ id }) => id === by.id)?.name ?? by.id);
  const decided = ({ decidedBy, person }: ActivityEntry) => {
    if (decidedBy === 'default') return words.byDefault;
    if (decidedBy === 'no answer') return words.noAnswer;
    if ('userId' in decidedBy) return person ?? words.byYou;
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

/** The inner parts of NetroBot, which few people ever change. */
const inner = ['agents', 'framework'];

/** Agents to add, tool packs, a tab for each other type of plugin, and one to add more. */
const tabs: [string, string][] = [
  ['agents', words.agents],
  ['tools', words.toolPacks],
  ['models', words.types.models],
  ['channels', words.types.channels],
  ['memory', words.types.memory],
  ['automation', words.types.automation],
  ['safety', words.types.safety],
  ['accounts', words.types.accounts],
  ['add', words.addPlugin],
  ['advanced', words.advanced],
];

export function Plugins({ agents, tab }: { agents: Agent[]; tab?: string | undefined }) {
  const { value, problem, reload } = useLoaded<PluginForm[]>('/api/plugins');
  const now = tabs.some(([id]) => id === tab) ? tab! : 'agents';
  return (
    <section>
      <h1>{words.plugins}</h1>
      <Tabs screen="plugins" tabs={tabs} now={now} />
      <Problem text={problem} />
      {now === 'agents' && <Catalogue />}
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
        ?.filter(({ type }) => {
          if (now === 'advanced') return inner.includes(type);
          return now !== 'agents' && type === (now === 'tools' ? 'gateways' : now);
        })
        .map((plugin) => (
          <PluginCard key={plugin.id} plugin={plugin} reload={reload} />
        ))}
      {now === 'advanced' && (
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
  ['brands', words.brands],
  ['users', words.users],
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
      {now === 'brands' && <Brands />}
      {now === 'users' && <Users />}
      {now === 'devices' && <SharingCard />}
      {now === 'password' && <ChangePassword recovery={words.keepCode} />}
      {now === 'backups' && <BackupCard />}
      {now === 'updates' && <UpdateCard />}
    </section>
  );
}
