import type { Agent } from '@netro-runtime/contracts';
import type { FolderList, LibraryView } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { Icon } from './Icon.js';
import { words } from './words.js';
import { served } from './base.js';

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

const size = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Puts a file in a library. */
export async function upload(libraryId: string, file: File) {
  const response = await fetch(
    `/api/libraries/${libraryId}/files?${new URLSearchParams({ name: file.name })}`,
    { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file },
  ).catch(() => {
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

function Folder(props: { folder: LibraryView['folders'][number]; remove(): void }) {
  const { path, files, left, more, problem, unread } = props.folder;
  return (
    <li className="item">
      <div>
        <p>{path}</p>
        <p className="quiet">
          {problem ?? (left > 0 ? words.readingFiles(files - left, files) : words.files(files))}
          {more && ` ${words.tooManyFiles}`}
        </p>
        {unread.length > 0 && (
          <details>
            <summary>{words.unreadFiles}</summary>
            <ul>
              {unread.map(({ file, problem }) => (
                <li key={file}>
                  {file}: {problem}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <button type="button" onClick={props.remove}>
        {words.takeOut}
      </button>
    </li>
  );
}

function Library(props: {
  library: LibraryView;
  agents: Agent[];
  open: boolean;
  reload(): Promise<void>;
}) {
  const { library, agents, reload } = props;
  const { id, name, agentIds, files, folders } = library;
  const [choosing, setChoosing] = useState(false);
  const [renamed, setRenamed] = useState<string>();
  const { work, busy, shown } = useWork(reload);
  const users = agents.filter((agent) => agentIds.includes(agent.id)).map((agent) => agent.name);
  const count = files.length + folders.reduce((sum, folder) => sum + folder.files, 0);

  return (
    <Fold title={name} about={`${words.files(count)}. ${words.usedBy(users)}`} open={props.open}>
      <h3>{words.libraryFiles}</h3>
      {files.length > 0 && (
        <ul className="items">
          {files.map((file) => (
            <li key={file.name} className="item">
              <div>
                <p>
                  <a
                    href={served(`/api/libraries/${id}/files/${encodeURIComponent(file.name)}`)}
                    download
                  >
                    {file.name}
                  </a>
                </p>
                <p className="quiet">
                  {size(file.bytes)}
                  {file.problem && `. ${file.problem}`}
                </p>
              </div>
              <button
                type="button"
                className="danger"
                aria-label={words.remove(file.name)}
                onClick={() => {
                  if (!confirm(words.confirmDeleteFile(file.name))) return;
                  void work(() =>
                    call(`/api/libraries/${id}/files/${encodeURIComponent(file.name)}`, 'DELETE'),
                  );
                }}
              >
                {words.forget}
              </button>
            </li>
          ))}
        </ul>
      )}
      <label>
        {words.addFiles}
        <input
          type="file"
          multiple
          disabled={busy}
          accept=".pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.yaml,.yml,.log"
          onChange={(event) => {
            const { target } = event;
            const chosen = [...(target.files ?? [])];
            void work(async () => {
              for (const file of chosen) await upload(id, file);
            }).then(() => (target.value = ''));
          }}
        />
      </label>

      <h3>{words.libraryFolders}</h3>
      <p className="quiet">{words.libraryFoldersNote}</p>
      {folders.length > 0 && (
        <ul className="items">
          {folders.map((folder) => (
            <Folder
              key={folder.id}
              folder={folder}
              remove={() =>
                void work(() => call(`/api/libraries/${id}/folders/${folder.id}`, 'DELETE'))
              }
            />
          ))}
        </ul>
      )}
      {choosing ? (
        <ChooseFolder
          close={() => setChoosing(false)}
          choose={async (path) => {
            if (await work(() => call(`/api/libraries/${id}/folders`, 'POST', { path }))) {
              setChoosing(false);
            }
          }}
        />
      ) : (
        <button type="button" onClick={() => setChoosing(true)}>
          <Icon name="plus" /> {words.addFolder}
        </button>
      )}
      {shown}

      <fieldset>
        <legend>{words.libraryAgents}</legend>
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
      </fieldset>

      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          void work(() => call(`/api/libraries/${id}/name`, 'PUT', { name: renamed })).then(
            (done) => done && setRenamed(undefined),
          );
        }}
      >
        <label>
          {words.libraryName}
          <input
            required
            maxLength={60}
            value={renamed ?? name}
            onChange={(event) => setRenamed(event.target.value)}
          />
        </label>
        {renamed !== undefined && renamed !== name && <button type="submit">{words.save}</button>}
      </form>
      <button
        type="button"
        className="danger"
        onClick={() => {
          if (!confirm(words.confirmDeleteLibrary(name, files.length))) return;
          void work(() => call(`/api/libraries/${id}`, 'DELETE'));
        }}
      >
        {words.deleteLibrary}
      </button>
    </Fold>
  );
}

export function Libraries({ agents }: { agents: Agent[] }) {
  const { value, problem, reload } = useLoaded<LibraryView[]>('/api/libraries', 3000);
  const [name, setName] = useState('');
  const { work, shown } = useWork(reload);
  const create = (event: FormEvent) => {
    event.preventDefault();
    void work(() => call('/api/libraries', 'POST', { name })).then((done) => done && setName(''));
  };
  return (
    <section>
      <h1>{words.libraries}</h1>
      <p className="quiet">{words.librariesNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {value?.map((library, index) => (
        <Library
          key={library.id}
          library={library}
          agents={agents}
          open={index === 0}
          reload={reload}
        />
      ))}
      <form className="card" onSubmit={create}>
        <label>
          {words.newLibrary}
          <input
            required
            maxLength={60}
            placeholder={words.libraryExample}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button type="submit">{words.create}</button>
        {shown}
      </form>
    </section>
  );
}
