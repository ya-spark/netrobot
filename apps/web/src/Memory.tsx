import type { Memories, MemoryItem } from '@netrobot/contracts';
import { type ChangeEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

type Act = (work: () => Promise<unknown>) => Promise<void>;

/** By name, with what is in no group at the end. */
function grouped(items: MemoryItem[]): [string, MemoryItem[]][] {
  const groups = Map.groupBy(items, ({ group }) => group ?? '');
  return [...groups].sort(([a], [b]) => (a && b ? a.localeCompare(b) : a ? -1 : 1));
}

function Item({ item, act }: { item: MemoryItem; act: Act }) {
  const [text, setText] = useState<string>();
  const [group, setGroup] = useState('');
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
                  await call(`/api/memories/${item.id}`, 'PATCH', { text, group });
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

export function MemoryScreen() {
  const { value, problem, reload } = useLoaded<Memories>('/api/memories', 5000);
  const [failed, setFailed] = useState<string>();
  const [done, setDone] = useState<string>();

  const act: Act = async (work) => {
    setFailed(undefined);
    setDone(undefined);
    try {
      await work();
    } catch (error) {
      setFailed((error as Error).message);
    }
    await reload();
  };

  function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void act(async () => {
      const items = JSON.parse(await file.text()) as unknown;
      const { moved } = await call<{ moved: number }>('/api/memories/import', 'POST', items);
      setDone(words.imported(moved));
    });
  }

  return (
    <section>
      <h1>{words.memory}</h1>
      {(failed ?? problem) && <p className="notice">{failed ?? problem}</p>}
      {value && (
        <>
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
          {value.waiting.length > 0 && <h2>{words.toSave}</h2>}
          {value.waiting.map(({ id, text }) => (
            <article key={id} className="card ask">
              <p>{text}</p>
              {[true, false].map((save) => (
                <button
                  key={String(save)}
                  type="button"
                  onClick={() =>
                    void act(() => call(`/api/memories/waiting/${id}`, 'POST', { save }))
                  }
                >
                  {save ? words.saveIt : words.dontSave}
                </button>
              ))}
            </article>
          ))}
          <h2>{words.remembered}</h2>
          {value.items.length === 0 && (
            <p className="empty">
              <Icon name="memory" /> {words.nothingRemembered}
            </p>
          )}
          {value.items.length > 0 && (
            <>
              <datalist id="memory-groups">
                {grouped(value.items).map(([name]) => name && <option key={name} value={name} />)}
              </datalist>
              {grouped(value.items).map(([name, items]) => (
                <Fold
                  key={name}
                  open
                  title={name || words.notSorted}
                  about={words.memoryCount(items.length)}
                >
                  <div className="items">
                    {items.map((item) => (
                      <Item key={item.id} item={item} act={act} />
                    ))}
                  </div>
                </Fold>
              ))}
            </>
          )}
          <h2>{words.moveMemories}</h2>
          <div className="card">
            <p>
              <a className="button" href="/api/memories/export?as=text" download>
                {words.downloadText}
              </a>
              <a className="button" href="/api/memories/export" download>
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
      )}
    </section>
  );
}
