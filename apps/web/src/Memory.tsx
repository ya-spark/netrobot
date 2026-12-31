import type { Agent, MemoryItem, MemoryPlace } from '@netro-runtime/contracts';
import type { Memories, Profile } from '@netrobot/api';
import { type ChangeEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { Icon } from './Icon.js';
import { Tabs } from './Tabs.js';
import { words } from './words.js';
import { served } from './base.js';

type Act = (work: () => Promise<unknown>) => Promise<void>;

/** By name, with what is in no group at the end. */
function grouped(items: MemoryItem[]): [string, MemoryItem[]][] {
  const groups = Map.groupBy(items, ({ group }) => group ?? '');
  return [...groups].sort(([a], [b]) => (a && b ? a.localeCompare(b) : a ? -1 : 1));
}

/** The same as in the core: what is shared has no owner of its own. */
const memoryOf = ({ layer, ownerId }: Pick<MemoryItem, 'layer' | 'ownerId'>) =>
  layer === 'user' ? 'shared' : ownerId;

function Item({ item, places, act }: { item: MemoryItem; places: MemoryPlace[]; act: Act }) {
  const [text, setText] = useState<string>();
  const [group, setGroup] = useState('');
  const [memoryId, setMemoryId] = useState('');
  const chat = item.source.type === 'chat' ? item.source.id : undefined;
  return (
    <article className="item">
      <div>
        {text === undefined ? (
          <p>{item.text}</p>
        ) : (
          <>
            <textarea rows={2} value={text} onChange={(event) => setText(event.target.value)} />
            <label>
              {words.group}
              <input
                list="memory-groups"
                maxLength={40}
                value={group}
                onChange={(event) => setGroup(event.target.value)}
              />
            </label>
            <label>
              {words.inMemory}
              <select value={memoryId} onChange={(event) => setMemoryId(event.target.value)}>
                {places.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <p className="quiet">
          {words.savedOn(new Date(item.savedAt).toLocaleDateString())}
          {chat && (
            <>
              , <a href={`#/chat/${chat}`}>{words.fromChat}</a>
            </>
          )}
        </p>
      </div>
      <div className="does">
        {text === undefined ? (
          <button
            type="button"
            onClick={() => {
              setText(item.text);
              setGroup(item.group ?? '');
              setMemoryId(memoryOf(item));
            }}
          >
            {words.edit}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="primary"
              disabled={text.trim() === ''}
              onClick={() =>
                void act(async () => {
                  await call(`/api/memories/${item.id}`, 'PATCH', { text, group, memoryId });
                  setText(undefined);
                })
              }
            >
              {words.save}
            </button>
            <button type="button" onClick={() => setText(undefined)}>
              {words.cancel}
            </button>
          </>
        )}
        <button
          type="button"
          className="danger"
          onClick={() => void act(() => call(`/api/memories/${item.id}`, 'DELETE'))}
        >
          {words.forget}
        </button>
      </div>
    </article>
  );
}

/** The same as in the core. */
const aboutYou = 'About you';

/** The start of the shared memory: what the person wrote about themselves, and what was learned. */
function AboutYou(props: { items: MemoryItem[]; places: MemoryPlace[]; act: Act }) {
  const { items, places, act } = props;
  const { value, problem, reload } = useLoaded<Profile>('/api/profile');
  const [text, setText] = useState<string>();
  const now = text ?? value?.about ?? '';
  return (
    <Fold open title={aboutYou} about={words.aboutYouInShared}>
      {problem && <p className="notice">{problem}</p>}
      {value && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
              await call('/api/profile', 'PUT', { about: now, timeZone });
              await reload();
              setText(undefined);
            });
          }}
        >
          <textarea
            aria-label={aboutYou}
            rows={3}
            maxLength={1000}
            placeholder={words.profileExamples.about}
            value={now}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" disabled={now === value.about}>
            {words.save}
          </button>
        </form>
      )}
      {items.length > 0 && (
        <div className="items">
          {items.map((item) => (
            <Item key={item.id} item={item} places={places} act={act} />
          ))}
        </div>
      )}
    </Fold>
  );
}

function AddMemory({ act }: { act: Act }) {
  const [name, setName] = useState('');
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void act(async () => {
          const { id } = await call<{ id: string }>('/api/memories/places', 'POST', { name });
          location.hash = `#/memories/${id}`;
        });
      }}
    >
      <p className="quiet">{words.addMemoryNote}</p>
      <label>
        {words.memoryName}
        <input
          required
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <button type="submit">{words.addMemory}</button>
    </form>
  );
}

/** Which agents use a memory, each tick at once. */
function Users({ place, agents, act }: { place: MemoryPlace; agents: Agent[]; act: Act }) {
  const [busy, setBusy] = useState(false);
  const has = place.agentIds.filter((id) => agents.some((agent) => agent.id === id));
  const set = async (agentIds: string[]) => {
    setBusy(true);
    await act(() => call(`/api/memories/places/${place.id}/agents`, 'PUT', { agentIds }));
    setBusy(false);
  };
  return (
    <div className="card">
      <fieldset disabled={busy}>
        <legend>{words.whoUsesMemory}</legend>
        {agents.length === 0 && <p className="quiet">{words.noOtherAgents}</p>}
        {agents.map(({ id, name }) => (
          <label key={id} className="check">
            <input
              type="checkbox"
              checked={has.includes(id)}
              onChange={(event) =>
                void set(event.target.checked ? [...has, id] : has.filter((one) => one !== id))
              }
            />
            {name}
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/** The name of a memory the person added, and a way to delete it. */
function About(props: { place: MemoryPlace; count: number; act: Act }) {
  const { place, count, act } = props;
  const [name, setName] = useState<string>();
  const path = `/api/memories/places/${place.id}`;
  return (
    <div className="about-memory">
      {place.kind === 'named' && name === undefined && (
        <>
          <button type="button" onClick={() => setName(place.name)}>
            {words.rename}
          </button>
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
        </>
      )}
      {name !== undefined && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              await call(path, 'PATCH', { name });
              setName(undefined);
            });
          }}
        >
          <input
            required
            maxLength={60}
            aria-label={words.memoryName}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="primary">
            {words.save}
          </button>
          <button type="button" onClick={() => setName(undefined)}>
            {words.cancel}
          </button>
        </form>
      )}
    </div>
  );
}

/** What is remembered, and a way to change it that says what went wrong. */
function useMemories(after?: () => Promise<void>) {
  const { value, problem, reload } = useLoaded<Memories>('/api/memories', 5000);
  const [failed, setFailed] = useState<string>();
  const act: Act = async (work) => {
    setFailed(undefined);
    try {
      await work();
    } catch (error) {
      setFailed((error as Error).message);
    }
    await Promise.all([reload(), after?.()]);
  };
  return { value, problem: failed ?? problem, act };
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

/** All that is in one memory, by group. */
function Content({ place, all, act }: { place: MemoryPlace; all: Memories; act: Act }) {
  const inPlace = all.items.filter((item) => memoryOf(item) === place.id);
  const shared = place.kind === 'shared';
  const items = shared ? inPlace.filter(({ group }) => group !== aboutYou) : inPlace;
  const groups = new Set([aboutYou, ...all.items.flatMap(({ group }) => group || [])]);
  return (
    <>
      <datalist id="memory-groups">
        {[...groups].map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      {shared && (
        <AboutYou
          items={inPlace.filter(({ group }) => group === aboutYou)}
          places={all.places}
          act={act}
        />
      )}
      {inPlace.length === 0 && !shared && (
        <p className="empty">
          <Icon name="memory" /> {words.nothingRemembered}
        </p>
      )}
      {grouped(items).map(([name, items]) => (
        <Fold
          key={name}
          open
          title={name || words.notSorted}
          about={words.memoryCount(items.length)}
        >
          <div className="items">
            {items.map((item) => (
              <Item key={item.id} item={item} places={all.places} act={act} />
            ))}
          </div>
        </Fold>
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
          </a>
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

/** Netro's own memory, which no other agent can see. */
export function NetroMemory({ main }: { main: Agent }) {
  const { value, problem, act } = useMemories();
  const place = value?.places.find(({ id }) => id === main.id);
  return (
    <section>
      <h1>{words.memory}</h1>
      <p className="quiet">
        {words.netroMemoryNote} <a href="#/memories">{words.memories}</a>
      </p>
      {problem && <p className="notice">{problem}</p>}
      {value && place && (
        <>
          <ToSave waiting={value.waiting.filter((item) => memoryOf(item) === main.id)} act={act} />
          <Content place={place} all={value} act={act} />
        </>
      )}
    </section>
  );
}

/** Every memory but Netro's own, and which agents use each. */
export function MemoriesScreen(props: {
  agents: Agent[];
  mainId: string | undefined;
  tab: string | undefined;
  reload(): Promise<void>;
}) {
  const { agents, mainId, tab, reload } = props;
  const { value, problem, act } = useMemories(reload);
  const places = (value?.places ?? []).filter(({ id }) => id !== mainId);
  const adding = tab === 'add';
  const place = places.find(({ id }) => id === tab) ?? places[0];

  return (
    <section>
      <h1>{words.memories}</h1>
      <p className="quiet">{words.memoriesPageNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {value && (
        <>
          <ToSave waiting={value.waiting.filter((item) => memoryOf(item) !== mainId)} act={act} />
          <Tabs
            screen="memories"
            tabs={[
              ...places.map(({ id, name }): [string, string] => [id, name]),
              ['add', words.addMemory],
            ]}
            now={adding ? 'add' : (place?.id ?? '')}
          />
          {adding && <AddMemory act={act} />}
          {!adding && place && (
            <div key={place.id}>
              <About
                place={place}
                count={value.items.filter((item) => memoryOf(item) === place.id).length}
                act={act}
              />
              {place.kind !== 'project' && (
                <Users place={place} agents={agents.filter(({ id }) => id !== mainId)} act={act} />
              )}
              <Content place={place} all={value} act={act} />
            </div>
          )}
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
