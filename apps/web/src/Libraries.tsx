import type { Agent } from '@netro-runtime/contracts';
import type { FolderList, LibraryView } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Explorer } from './Explorer.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

export function useWork(reload: () => Promise<void>) {
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    setBusy(true);
    try {
      await run();
      return true;
    } catch (error) {
      setProblem((error as Error).message);
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  };
  const shown = problem && (
    <p className="notice" role="alert">
      {problem}
    </p>
  );
  return { work, busy, shown };
}

export const size = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Puts a file in a library, in one of its own folders if it is given. */
export async function upload(libraryId: string, file: File, folder = '') {
  const query = new URLSearchParams({ name: file.name, ...(folder && { folder }) });
  const response = await fetch(`/api/libraries/${libraryId}/files?${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  }).catch(() => {
    throw new Error(words.unreachable);
  });
  if (response.ok) return;
  const { message } = (await response.json().catch(() => ({}))) as { message?: string };
  throw new Error(`${file.name}: ${message ?? words.failed}`);
}

/** Walks through the folders of the computer NetroBot runs on. */
export function ChooseFolder(props: { choose(path: string): Promise<void>; close(): void }) {
  const [at, setAt] = useState('');
  const [typed, setTyped] = useState<string>();
  const { value, problem } = useLoaded<FolderList>(
    `/api/folders?${new URLSearchParams({ path: at })}`,
  );
  const go = (path: string) => {
    setAt(path);
    setTyped(undefined);
  };
  return (
    <div className="chooser">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (typed !== undefined) go(typed);
        }}
      >
        <label>
          {words.folderPath}
          <input
            value={typed ?? value?.path ?? at}
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
      </form>
      {value && value.starts.length > 1 && (
        <p>
          {value.starts.map(({ name, path }) => (
            <button key={path} type="button" onClick={() => go(path)}>
              {name}
            </button>
          ))}
        </p>
      )}
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <ul className="folders" aria-label={words.foldersHere}>
        {value?.up !== undefined && (
          <li>
            <button type="button" className="plain" onClick={() => go(value.up!)}>
              {words.folderUp}
            </button>
          </li>
        )}
        {value?.folders.map(({ name, path }) => (
          <li key={path}>
            <button type="button" className="plain" onClick={() => go(path)}>
              <Icon name="libraries" /> {name}
            </button>
          </li>
        ))}
        {value?.folders.length === 0 && <li className="quiet">{words.noFoldersHere}</li>}
      </ul>
      <p>
        <button
          type="button"
          className="primary"
          disabled={typed === undefined && !value}
          onClick={() => void props.choose(typed ?? value!.path)}
        >
          {words.useFolder}
        </button>
        <button type="button" onClick={props.close}>
          {words.cancel}
        </button>
      </p>
    </div>
  );
}

/** What a library holds, in a few words. */
function about({ files, folders }: LibraryView) {
  const count = files.length + folders.reduce((sum, folder) => sum + folder.files, 0);
  const left = folders.reduce((sum, folder) => sum + folder.left, 0);
  const unread =
    files.filter(({ problem }) => problem).length +
    folders.reduce((sum, folder) => sum + folder.unread.length, 0);
  return { count, left, unread, lost: folders.filter(({ problem }) => problem) };
}

function List(props: { libraries: LibraryView[]; agents: Agent[]; reload(): Promise<void> }) {
  const { libraries, agents, reload } = props;
  const [name, setName] = useState<string>();
  const { work, shown } = useWork(reload);
  const create = (event: FormEvent) => {
    event.preventDefault();
    void work(async () => {
      const { id } = await call<{ id: string }>('/api/libraries', 'POST', { name });
      location.hash = `/libraries/${id}`;
    });
  };
  return (
    <section>
      <div className="titled">
        <h1>{words.libraries}</h1>
        {name === undefined && (
          <button type="button" onClick={() => setName('')}>
            <Icon name="plus" /> {words.newLibrary}
          </button>
        )}
      </div>
      <p className="quiet">{words.librariesNote}</p>
      {name !== undefined && (
        <form className="card" onSubmit={create}>
          <label>
            {words.libraryName}
            <input
              required
              autoFocus
              maxLength={60}
              placeholder={words.libraryExample}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button type="submit">{words.create}</button>
          <button type="button" onClick={() => setName(undefined)}>
            {words.cancel}
          </button>
          {shown}
        </form>
      )}
      <div className="cards">
        {libraries.map((library) => {
          const { count, left, unread, lost } = about(library);
          const users = agents.filter(({ id }) => library.agentIds.includes(id));
          return (
            <a key={library.id} className="card open" href={`#/libraries/${library.id}`}>
              <b className="with-icon">
                <Icon name="libraries" /> {library.name}
              </b>
              <span>{left > 0 ? words.readingFiles(count - left, count) : words.files(count)}</span>
              <span className="quiet">{words.usedBy(users.map((agent) => agent.name))}</span>
              {unread > 0 && <span className="wrong">{words.unreadCount(unread)}</span>}
              {lost.map(({ id, problem }) => (
                <span key={id} className="wrong">
                  {problem}
                </span>
              ))}
            </a>
          );
        })}
      </div>
    </section>
  );
}

function LibrarySettings(props: {
  library: LibraryView;
  agents: Agent[];
  reload(): Promise<void>;
}) {
  const { library, agents, reload } = props;
  const { id, name, agentIds, files, folders } = library;
  const [renamed, setRenamed] = useState(name);
  const { work, busy, shown } = useWork(reload);
  return (
    <>
      {shown}
      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          void work(() => call(`/api/libraries/${id}/name`, 'PUT', { name: renamed }));
        }}
      >
        <label>
          {words.libraryName}
          <input
            required
            maxLength={60}
            value={renamed}
            onChange={(event) => setRenamed(event.target.value)}
          />
        </label>
        <button type="submit" disabled={busy || renamed === name}>
          {words.save}
        </button>
      </form>
      <section className="card">
        <h2>{words.libraryAgents}</h2>
        {agents.map((agent) => (
          <label key={agent.id} className="check">
            <input
              type="checkbox"
              checked={agentIds.includes(agent.id)}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.checked
                  ? [...agentIds, agent.id]
                  : agentIds.filter((item) => item !== agent.id);
                void work(() => call(`/api/libraries/${id}/agents`, 'PUT', { agentIds: next }));
              }}
            />
            {agent.name}
          </label>
        ))}
      </section>
      {folders.length > 0 && (
        <section className="card">
          <h2>{words.libraryFolders}</h2>
          <p className="quiet">{words.libraryFoldersNote}</p>
          <ul className="items">
            {folders.map((folder) => (
              <li key={folder.id} className="item">
                <div>
                  <p>{folder.path}</p>
                  <p className="quiet">
                    {folder.problem ?? words.files(folder.files)}
                    {folder.more && ` ${words.tooManyFiles}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void work(() => call(`/api/libraries/${id}/folders/${folder.id}`, 'DELETE'))
                  }
                >
                  {words.takeOut}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="card">
        <h2>{words.deleteLibrary}</h2>
        <p className="quiet">{words.deleteLibraryNote}</p>
        <button
          type="button"
          className="danger"
          onClick={() => {
            if (!confirm(words.confirmDeleteLibrary(name, files.length))) return;
            void work(async () => {
              await call(`/api/libraries/${id}`, 'DELETE');
              location.hash = '/libraries';
            });
          }}
        >
          {words.deleteLibrary}
        </button>
      </section>
    </>
  );
}

/** The libraries, or one of them: `path` is what follows "#/libraries/" in the address. */
export function Libraries({ agents, path }: { agents: Agent[]; path: string[] }) {
  const { value, problem, reload } = useLoaded<LibraryView[]>('/api/libraries', 5000);
  const [id, tab, folder] = path;
  const library = value?.find((one) => one.id === id);
  if (id === undefined || (value && !library)) {
    return (
      <>
        {problem && <p className="notice">{problem}</p>}
        <List libraries={value ?? []} agents={agents} reload={reload} />
      </>
    );
  }
  const now = tab === 'settings' ? tab : 'files';
  return (
    <section className="wide">
      <a className="back" href="#/libraries">
        ‹ {words.libraries}
      </a>
      <h1>{library?.name}</h1>
      <div className="tabs" role="navigation" aria-label={library?.name}>
        <a href={`#/libraries/${id}`} aria-current={now === 'files' ? 'page' : undefined}>
          {words.libraryFiles}
        </a>
        <a
          href={`#/libraries/${id}/settings`}
          aria-current={now === 'settings' ? 'page' : undefined}
        >
          {words.settings}
        </a>
      </div>
      {problem && <p className="notice">{problem}</p>}
      {library && now === 'settings' && (
        <LibrarySettings key={id} library={library} agents={agents} reload={reload} />
      )}
      {now === 'files' && (
        <Explorer key={id} id={id} folder={folder ? decodeURIComponent(folder) : ''} />
      )}
    </section>
  );
}
