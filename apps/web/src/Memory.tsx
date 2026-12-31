import type { Agent, MemoryItem } from '@netro-runtime/contracts';
import type { Memories } from '@netrobot/api';
import { type ChangeEvent, type FormEvent, type ReactNode, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Icon } from './Icon.js';
import { words } from './words.js';
import { served } from './base.js';
import { isIn, join, partsOf, treeOf } from './topics.js';

type Act = (work: () => Promise<unknown>) => Promise<boolean>;
type Place = Memories['places'][number];

/** The same as in the core. */
const aboutYou = 'About you';

/** The same as in the core: what is shared has no owner of its own. */
const memoryOf = ({ layer, ownerId }: Pick<MemoryItem, 'layer' | 'ownerId'>) =>
  layer === 'user' ? 'shared' : ownerId;

/** Topics are one part of the address, whatever is in their name. */
const at = (id: string, topic?: string) =>
  `#/memories/${id}${topic ? `/${encodeURIComponent(topic)}` : ''}`;
function readTopic(part: string | undefined) {
  try {
    return decodeURIComponent(part ?? '');
  } catch {
    return '';
  }
}

/** By name, with what is in no group at the end. What is about the person comes first. */
function grouped(items: MemoryItem[]): [string, MemoryItem[]][] {
  const rank = (name: string) => (name === aboutYou ? 0 : name ? 1 : 2);
  const groups = Map.groupBy(items, ({ group }) => group ?? '');
  return [...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

/** What is remembered, and a way to change it that says what went wrong. */
function useMemories(after?: () => Promise<void>) {
  const { value, problem, reload } = useLoaded<Memories>('/api/memories', 5000);
  const [failed, setFailed] = useState<string>();
  const act: Act = async (work) => {
    setFailed(undefined);
    let isDone = true;
    try {
      await work();
    } catch (error) {
      setFailed((error as Error).message);
      isDone = false;
    }
    await Promise.all([reload(), after?.()]);
    return isDone;
  };
  return { value, problem: failed ?? problem, act };
}

/** One line of a memory. It is changed where it stands. */
function Line(props: { item: MemoryItem; places: Place[]; label: string; act: Act }) {
  const { item, places, label, act } = props;
  const [draft, setDraft] = useState<{ text: string; group: string; memoryId: string }>();
  const chat = item.source.type === 'chat' ? item.source.id : undefined;
  if (draft) {
    const change = (part: Partial<typeof draft>) => setDraft({ ...draft, ...part });
    const save = (event: FormEvent) => {
      event.preventDefault();
      void act(() => call(`/api/memories/${item.id}`, 'PATCH', draft)).then(
        (isDone) => isDone && setDraft(undefined),
      );
    };
    return (
      <li>
        <form className="line-form" onSubmit={save}>
          <textarea
            autoFocus
            rows={3}
            aria-label={words.whatToRemember}
            value={draft.text}
            onChange={(event) => change({ text: event.target.value })}
          />
          <div className="fields">
            <label>
              {label}
              <input
                list="memory-groups"
                maxLength={120}
                value={draft.group}
                onChange={(event) => change({ group: event.target.value })}
              />
            </label>
            <label>
              {words.inMemory}
              <select
                value={draft.memoryId}
                onChange={(event) => change({ memoryId: event.target.value })}
              >
                {places.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button type="submit" className="primary" disabled={draft.text.trim() === ''}>
            {words.save}
          </button>
          <button type="button" onClick={() => setDraft(undefined)}>
            {words.cancel}
          </button>
        </form>
      </li>
    );
  }
  return (
    <li>
      <div>
        <p>{item.text}</p>
        <p className="quiet">
          {words.savedOn(new Date(item.savedAt).toLocaleDateString())}
          {chat && (
            <>
              , <a href={`#/chat/${chat}`}>{words.fromChat}</a>
            </>
          )}
        </p>
      </div>
      <button
        type="button"
        className="plain"
        aria-label={`${words.edit}: ${item.text}`}
        title={words.edit}
        onClick={() =>
          setDraft({ text: item.text, group: item.group ?? '', memoryId: memoryOf(item) })
        }
      >
        <Icon name="edit" />
      </button>
      <button
        type="button"
        className="plain"
        aria-label={`${words.forget}: ${item.text}`}
        title={words.forget}
        onClick={() => {
          if (!confirm(words.confirmForget)) return;
          void act(() => call(`/api/memories/${item.id}`, 'DELETE'));
        }}
      >
        <Icon name="trash" />
      </button>
    </li>
  );
}

/** A place to write something into a memory. In a list, a group can be given with it. */
function AddLine(props: {
  memoryId: string;
  /** The topic it goes in. Without one, the person can give a group. */
  topic?: string | undefined;
  usual?: string | undefined;
  act: Act;
}) {
  const { memoryId, topic, usual = '', act } = props;
  const [text, setText] = useState('');
  const [group, setGroup] = useState(usual);
  const send = () => {
    if (text.trim() === '') return;
    const line = { memoryId, text, group: topic ?? group };
    void act(() => call('/api/memories', 'POST', line)).then((isDone) => isDone && setText(''));
  };
  return (
    <form
      className="add-line"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <textarea
        rows={1}
        aria-label={words.whatToRemember}
        placeholder={topic ? words.addTo(topic) : words.addLine}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
      />
      {topic === undefined && (
        <input
          list="memory-groups"
          maxLength={120}
          aria-label={words.group}
          placeholder={words.groupOptional}
          value={group}
          onChange={(event) => setGroup(event.target.value)}
        />
      )}
      <button type="submit" className="primary" disabled={text.trim() === ''}>
        {words.add}
      </button>
    </form>
  );
}

/** Asks for one name, such as that of a topic. */
function NameForm(props: {
  label: string;
  name?: string;
  save(name: string): Promise<boolean>;
  close(): void;
}) {
  const [name, setName] = useState(props.name ?? '');
  return (
    <form
      className="name-form"
      onSubmit={(event) => {
        event.preventDefault();
        void props.save(name.trim()).then((isDone) => isDone && props.close());
      }}
    >
      <input
        required
        autoFocus
        maxLength={60}
        aria-label={props.label}
        placeholder={props.label}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => event.key === 'Escape' && props.close()}
      />
      <button type="submit" className="primary" disabled={name.trim() === ''}>
        {words.save}
      </button>
      <button type="button" onClick={props.close}>
        {words.cancel}
      </button>
    </form>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="empty">
    <Icon name="memory" /> {children}
  </p>
);

interface BodyProps {
  place: Place;
  all: Memories;
  /** Netro keeps what is about the person here, and it is always told that. */
  isNetros?: boolean;
  act: Act;
}

/** The lines of a memory, under the names of their groups. */
function Lines(props: BodyProps & { items: MemoryItem[]; label: string; topic?: string }) {
  const { items, all, isNetros, label, topic, act } = props;
  return grouped(items).map(([name, some]) => (
    <section key={name} className="lines">
      {/* The topic that is open has its name above it already. */}
      {(name || words.notSorted) !== topic && (
        <h3>
          {name || words.notSorted} <span className="quiet">{some.length}</span>
        </h3>
      )}
      {isNetros && name === aboutYou && <p className="quiet">{words.alwaysTold}</p>}
      <ul>
        {some.map((item) => (
          <Line key={item.id} item={item} places={all.places} label={label} act={act} />
        ))}
      </ul>
    </section>
  ));
}

/** A memory sorted in topics: the topics on one side, and what is in one on the other. */
function TopicsBody(
  props: BodyProps & { items: MemoryItem[]; open(topic: string): void; topic: string },
) {
  const { place, items, act, topic, open } = props;
  const [naming, setNaming] = useState<'new' | 'rename'>();
  const path = `/api/memories/places/${place.id}/topics`;
  const mine = props.all.items.filter((item) => memoryOf(item) === place.id);
  const tree = treeOf(place.topics ?? [], mine);
  const parts = partsOf(topic);
  const here = tree.find((one) => one.path.toLowerCase() === join(parts).toLowerCase());
  const shown = items.filter(({ group }) => isIn(group, topic));
  const show = (next: string) => {
    setNaming(undefined);
    open(next);
  };
  const link = (to: string, label: string, count: number, depth: number) => (
    <button
      key={to}
      type="button"
      className="plain"
      style={{ paddingLeft: `${0.6 + depth * 1.1}rem` }}
      aria-current={to === (here?.path ?? '') ? 'true' : undefined}
      onClick={() => show(to)}
    >
      <span>{label}</span>
      <span className="quiet">{count || ''}</span>
    </button>
  );
  return (
    <div className="topics">
      <div className="topic-tree card" role="navigation" aria-label={words.topics}>
        {link('', words.allTopics, mine.length, 0)}
        {tree.map((one) => link(one.path, one.name, one.count, one.depth))}
        {tree.length === 0 && <p className="quiet">{words.noTopics}</p>}
      </div>
      <div className="card">
        <div className="titled">
          <h2>{here ? here.path : words.allTopics}</h2>
          <button type="button" onClick={() => setNaming('new')}>
            <Icon name="plus" /> {here ? words.newSubtopic : words.newTopic}
          </button>
          {here && (
            <>
              <button type="button" onClick={() => setNaming('rename')}>
                {words.rename}
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (!confirm(words.confirmDeleteTopic(here.name, here.count))) return;
                  const query = `?topic=${encodeURIComponent(here.path)}`;
                  void act(() => call(`${path}${query}`, 'DELETE')).then(
                    (isDone) => isDone && show(join(parts.slice(0, -1))),
                  );
                }}
              >
                {words.forget}
              </button>
            </>
          )}
        </div>
        {naming && (
          <NameForm
            key={`${naming} ${topic}`}
            label={words.topicName}
            {...(naming === 'rename' && here && { name: here.name })}
            close={() => setNaming(undefined)}
            save={(name) =>
              act(async () => {
                if (naming === 'new') {
                  const made = { topic: join([...parts, name]) };
                  open((await call<{ topic: string }>(path, 'POST', made)).topic);
                } else {
                  const to = join([...parts.slice(0, -1), name]);
                  const change = { from: here!.path, to };
                  open((await call<{ topic: string }>(path, 'PATCH', change)).topic);
                }
              })
            }
          />
        )}
        <AddLine
          key={topic}
          memoryId={place.id}
          topic={here?.path ?? (props.isNetros ? aboutYou : '')}
          act={act}
        />
        {shown.length === 0 && <p className="quiet">{words.nothingRemembered}</p>}
        <Lines {...props} items={shown} label={words.topic} />
      </div>
    </div>
  );
}

/** All that is in one memory, with a way to look for something and to add to it. */
function Content(props: BodyProps & { topic: string; open(topic: string): void }) {
  const { place, all, isNetros, act } = props;
  const [asked, setAsked] = useState('');
  const inPlace = all.items.filter((item) => memoryOf(item) === place.id);
  const wanted = asked.trim().toLowerCase();
  const items = wanted
    ? inPlace.filter(({ text, group = '' }) => `${text} ${group}`.toLowerCase().includes(wanted))
    : inPlace;
  const groups = place.topics
    ? treeOf(place.topics, inPlace).map(({ path }) => path)
    : [...new Set(inPlace.flatMap(({ group }) => group || []))];
  return (
    <>
      <datalist id="memory-groups">
        {groups.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      {inPlace.length > 5 && (
        <input
          type="search"
          className="look-for"
          aria-label={words.searchMemory}
          placeholder={words.searchMemory}
          value={asked}
          onChange={(event) => setAsked(event.target.value)}
        />
      )}
      {place.topics ? (
        <TopicsBody {...props} items={items} />
      ) : (
        <div className="card lines-card">
          <AddLine memoryId={place.id} usual={isNetros ? aboutYou : undefined} act={act} />
          {items.length === 0 && (
            <p className="quiet">{wanted ? words.foundNone : words.nothingRemembered}</p>
          )}
          <Lines {...props} items={items} label={words.group} />
        </div>
      )}
    </>
  );
}

const kinds = [false, true];

/** Whether a memory is a list of lines, or sorted in topics. */
const Kind = (props: { inTopics: boolean; choose(inTopics: boolean): void }) => (
  <fieldset className="kinds">
    <legend>{words.memoryKind}</legend>
    {kinds.map((inTopics) => (
      <label key={String(inTopics)} className="check">
        <input
          type="radio"
          name="memory-kind"
          checked={props.inTopics === inTopics}
          onChange={() => props.choose(inTopics)}
        />
        <span>
          {inTopics ? words.kindTopics : words.kindLines}
          <span className="about">{inTopics ? words.kindTopicsNote : words.kindLinesNote}</span>
        </span>
      </label>
    ))}
  </fieldset>
);

function NewMemory({ agents, act }: { agents: Agent[]; act: Act }) {
  const [name, setName] = useState('');
  const [inTopics, setInTopics] = useState(false);
  const [agentIds, setAgentIds] = useState<string[]>([]);
  return (
    <>
      <a href="#/memories">{words.allMemories}</a>
      <h1>{words.newMemoryTitle}</h1>
      <p className="quiet">{words.addMemoryNote}</p>
      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            const { id } = await call<{ id: string }>('/api/memories/places', 'POST', {
              name,
              inTopics,
            });
            if (agentIds.length > 0) {
              await call(`/api/memories/places/${id}/agents`, 'PUT', { agentIds });
            }
            location.hash = at(id);
          });
        }}
      >
        <label>
          {words.memoryName}
          <input
            required
            autoFocus
            maxLength={60}
            placeholder={words.memoryExample}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Kind inTopics={inTopics} choose={setInTopics} />
        <Ticks agents={agents} has={agentIds} set={setAgentIds} />
        <button type="submit" className="primary" disabled={name.trim() === ''}>
          {words.create}
        </button>
      </form>
    </>
  );
}

/** Which agents use a memory. */
function Ticks(props: {
  agents: Agent[];
  has: string[];
  disabled?: boolean;
  set(ids: string[]): void;
}) {
  const { agents, has, disabled, set } = props;
  return (
    <fieldset disabled={disabled}>
      <legend>{words.whoUsesMemory}</legend>
      <p className="quiet">{agents.length === 0 ? words.noOtherAgents : words.netroUsesAll}</p>
      {agents.map(({ id, name }) => (
        <label key={id} className="check">
          <input
            type="checkbox"
            checked={has.includes(id)}
            onChange={(event) =>
              set(event.target.checked ? [...has, id] : has.filter((one) => one !== id))
            }
          />
          {name}
        </label>
      ))}
    </fieldset>
  );
}

/** One memory: its name, what is in it, and at the side who uses it and how it is sorted. */
function OneMemory(props: {
  place: Place;
  all: Memories;
  agents: Agent[];
  topic: string;
  act: Act;
}) {
  const { place, all, agents, topic, act } = props;
  const [renaming, setRenaming] = useState(false);
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const path = `/api/memories/places/${place.id}`;
  const count = all.items.filter((item) => memoryOf(item) === place.id).length;
  const has = place.agentIds.filter((id) => agents.some((agent) => agent.id === id));
  const users = agents.filter(({ id }) => has.includes(id)).map(({ name }) => name);
  return (
    <>
      <a href="#/memories">{words.allMemories}</a>
      {renaming ? (
        <NameForm
          label={words.memoryName}
          name={place.name}
          close={() => setRenaming(false)}
          save={(name) => act(() => call(path, 'PATCH', { name }))}
        />
      ) : (
        <div className="titled">
          <h1>{place.name}</h1>
          {place.kind === 'named' && (
            <button type="button" onClick={() => setRenaming(true)}>
              {words.rename}
            </button>
          )}
          {place.kind !== 'project' && (
            <button type="button" aria-expanded={settings} onClick={() => setSettings(!settings)}>
              <Icon name="settings" /> {words.settings}
            </button>
          )}
        </div>
      )}
      <p className="quiet">
        {words.memoryAbout[place.kind]}
        {place.kind !== 'project' && ` ${words.usedByAgents(users)}`}
      </p>
      {settings && (
        <div className="card">
          <Ticks
            agents={agents}
            has={has}
            disabled={busy}
            set={(agentIds) => {
              setBusy(true);
              void act(() => call(`${path}/agents`, 'PUT', { agentIds })).then(() =>
                setBusy(false),
              );
            }}
          />
          <Kind
            inTopics={place.topics !== undefined}
            choose={(inTopics) => void act(() => call(`${path}/kind`, 'PUT', { inTopics }))}
          />
          {place.kind === 'named' && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (!confirm(words.confirmDeleteMemory(place.name, count))) return;
                void act(async () => {
                  await call(path, 'DELETE');
                  location.hash = '#/memories';
                });
              }}
            >
              {words.deleteMemory}
            </button>
          )}
        </div>
      )}
      <Content
        place={place}
        all={all}
        act={act}
        topic={topic}
        open={(next) => (location.hash = at(place.id, next))}
      />
    </>
  );
}

/** Sensitive things that wait for a yes, of some of the memories. */
function ToSave({ waiting, act }: { waiting: Memories['waiting']; act: Act }) {
  if (waiting.length === 0) return null;
  return (
    <>
      <h2>{words.toSave}</h2>
      {waiting.map(({ id, text }) => (
        <article key={id} className="card ask">
          <p>{text}</p>
          {[true, false].map((save) => (
            <button
              key={String(save)}
              type="button"
              onClick={() => void act(() => call(`/api/memories/waiting/${id}`, 'POST', { save }))}
            >
              {save ? words.saveIt : words.dontSave}
            </button>
          ))}
        </article>
      ))}
    </>
  );
}

function MoveMemories({ act }: { act: Act }) {
  const [done, setDone] = useState<string>();
  function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setDone(undefined);
    void act(async () => {
      const items = JSON.parse(await file.text()) as unknown;
      const { moved } = await call<{ moved: number }>('/api/memories/import', 'POST', items);
      setDone(words.imported(moved));
    });
  }
  return (
    <>
      <h2>{words.moveMemories}</h2>
      <div className="card">
        <p className="quiet">{words.moveMemoriesNote}</p>
        <p>
          <a className="button" href={served('/api/memories/export?as=text')} download>
            {words.downloadText}
          </a>{' '}
          <a className="button" href={served('/api/memories/export')} download>
            {words.downloadData}
          </a>
        </p>
        <label>
          {words.importData}
          <input type="file" accept="application/json,.json" onChange={importFile} />
        </label>
        {done && <p role="status">{done}</p>}
      </div>
    </>
  );
}

/** What Netro knows about the person. No other agent can see it. */
export function NetroMemory({ mainId }: { mainId: string }) {
  const { value, problem, act } = useMemories();
  const [topic, setTopic] = useState('');
  const place = value?.places.find(({ id }) => id === mainId);
  return (
    <>
      <h2>{words.netroMemory}</h2>
      <p className="quiet">{words.netroMemoryNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {value && place && (
        <>
          <ToSave waiting={value.waiting.filter((item) => memoryOf(item) === mainId)} act={act} />
          <Content place={place} all={value} isNetros act={act} topic={topic} open={setTopic} />
          <details className="kind-of">
            <summary>{words.memoryKind}</summary>
            <Kind
              inTopics={place.topics !== undefined}
              choose={(inTopics) =>
                void act(() => call(`/api/memories/places/${mainId}/kind`, 'PUT', { inTopics }))
              }
            />
          </details>
        </>
      )}
    </>
  );
}

/** Every memory but Netro's own: all of them, or one that is open. */
export function MemoriesScreen(props: {
  agents: Agent[];
  mainId: string | undefined;
  path: string[];
  reload(): Promise<void>;
}) {
  const { mainId, path, reload } = props;
  const [tab, part] = path;
  const agents = props.agents.filter(({ id }) => id !== mainId);
  const { value, problem, act } = useMemories(reload);
  const places = (value?.places ?? []).filter(({ id }) => id !== mainId);
  const place = places.find(({ id }) => id === tab);
  const failed = problem && <p className="notice">{problem}</p>;

  if (tab === 'new') {
    return (
      <section>
        {failed}
        <NewMemory agents={agents} act={act} />
      </section>
    );
  }
  if (value && place) {
    return (
      <section className="wide">
        {failed}
        <OneMemory
          key={place.id}
          place={place}
          all={value}
          agents={agents}
          topic={readTopic(part)}
          act={act}
        />
      </section>
    );
  }
  return (
    <section>
      <div className="titled">
        <h1>{words.memories}</h1>
        <a className="button primary" href="#/memories/new">
          <Icon name="plus" /> {words.newMemoryTitle}
        </a>
      </div>
      <p className="quiet">
        {words.memoriesPageNote} <a href="#/profile/netro">{words.openNetroMemory}</a>
      </p>
      {failed}
      {value && tab && <Nothing>{words.memoryGone}</Nothing>}
      {value && (
        <>
          <ToSave waiting={value.waiting.filter((item) => memoryOf(item) !== mainId)} act={act} />
          <div className="picks">
            {places.map((one) => {
              const items = value.items.filter((item) => memoryOf(item) === one.id);
              const users = agents.filter(({ id }) => one.agentIds.includes(id));
              return (
                <a key={one.id} className="card pick memory" href={at(one.id)}>
                  <h3>
                    <Icon name={one.topics ? 'workflows' : 'memory'} /> {one.name}
                  </h3>
                  <p>
                    <span className="badge">{one.topics ? words.kindTopics : words.kindLines}</span>{' '}
                    <span className="quiet">{words.memoryCount(items.length)}</span>
                  </p>
                  <p className="newest">{items[0]?.text ?? words.nothingRemembered}</p>
                  <p className="quiet">
                    {one.kind === 'project'
                      ? words.memoryAbout.project
                      : words.usedByAgents(users.map(({ name }) => name))}
                  </p>
                </a>
              );
            })}
          </div>
          <h2>{words.learning}</h2>
          <div className="card">
            <label className="check">
              <input
                type="checkbox"
                checked={value.learning}
                onChange={(event) =>
                  void act(() =>
                    call('/api/memories/learning', 'PUT', { learning: event.target.checked }),
                  )
                }
              />
              {words.learn}
            </label>
            <p className="quiet">{words.learnNote}</p>
          </div>
          <MoveMemories act={act} />
        </>
      )}
    </section>
  );
}
