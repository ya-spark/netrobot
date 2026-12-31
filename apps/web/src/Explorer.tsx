import type { LibraryFile, LibraryFolder, LibraryHit } from '@netrobot/api';
import { type DragEvent, type FormEvent, useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { served } from './base.js';
import { Icon } from './Icon.js';
import { ChooseFolder, size, upload, useWork } from './Libraries.js';
import { Reply } from './Reply.js';
import { words } from './words.js';

const accepted = '.pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.yaml,.yml,.log';
const canRead = (name: string) =>
  accepted.split(',').some((end) => name.toLowerCase().endsWith(end));
const kindOf = (name: string) => name.split('.').at(-1)!.toLowerCase();
const join = (...parts: string[]) => parts.filter(Boolean).join('/');

type Column = 'name' | 'kind' | 'bytes' | 'changed' | 'state';
type State = 'ready' | 'reading' | 'unread';
const stateOf = ({ isRead, problem }: LibraryFile): State =>
  problem ? 'unread' : isRead ? 'ready' : 'reading';

/** The files that were dropped, each with the folder it was in. */
async function dropped(event: DragEvent): Promise<{ file: File; folder: string }[]> {
  const found: { file: File; folder: string }[] = [];
  // All of them have to be taken at once, before anything is waited for.
  const entries = [...event.dataTransfer.items].flatMap((item) => item.webkitGetAsEntry() ?? []);
  const walk = async (entry: FileSystemEntry, folder: string): Promise<void> => {
    if (entry.name.startsWith('.')) return;
    if (entry.isFile) {
      const file = await new Promise<File>((done, failed) =>
        (entry as FileSystemFileEntry).file(done, failed),
      );
      found.push({ file, folder });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // It gives a hundred at a time.
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((done, failed) =>
        reader.readEntries(done, failed),
      );
      if (some.length === 0) return;
      for (const one of some) await walk(one, join(folder, entry.name));
    }
  };
  for (const entry of entries) await walk(entry, '');
  return found;
}

/** The first rows of a table, as people read it. Quotes can hold commas and line ends. */
export function rowsOf(text: string, separator: string, most = 200): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let isQuoted = false;
  for (let at = 0; at < text.length && rows.length <= most; at++) {
    const letter = text[at]!;
    if (isQuoted) {
      if (letter !== '"') cell += letter;
      else if (text[at + 1] === '"') cell += text[++at]!;
      else isQuoted = false;
    } else if (letter === '"' && cell === '') isQuoted = true;
    else if (letter === separator || letter === '\n') {
      rows.at(-1)!.push(cell.replace(/\r$/, ''));
      cell = '';
      if (letter === '\n') rows.push([]);
    } else cell += letter;
  }
  if (cell !== '' || rows.at(-1)!.length > 0) rows.at(-1)!.push(cell);
  return rows.filter((row) => row.length > 0).slice(0, most);
}

function Preview(props: { id: string; file: LibraryFile; close(): void; remove?: () => void }) {
  const { id, file, close, remove } = props;
  const query = new URLSearchParams({ path: file.path });
  const { value, problem } = useLoaded<{ text: string; isCut: boolean; problem?: string }>(
    `/api/libraries/${id}/text?${query}`,
  );
  const kind = kindOf(file.name);
  const why = problem ?? value?.problem;
  const shown = (text: string) => {
    if (kind === 'md' || kind === 'markdown') return <Reply text={text} />;
    if (kind === 'csv' || kind === 'tsv') {
      const [head, ...rows] = rowsOf(text, kind === 'csv' ? ',' : '\t');
      return (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {head?.map((cell, at) => (
                  <th key={at}>{cell}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, at) => (
                <tr key={at}>
                  {row.map((cell, at) => (
                    <td key={at}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return <pre>{text}</pre>;
  };
  return (
    <aside className="card file-preview" aria-label={file.name}>
      <div className="titled">
        <h2>{file.name}</h2>
        <button type="button" className="plain" aria-label={words.close} onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      <p>
        <a className="button" href={served(`/api/libraries/${id}/file?${query}`)} download>
          <Icon name="download" /> {words.downloadFile}
        </a>
        {remove && (
          <button type="button" className="danger" onClick={remove}>
            {words.forget}
          </button>
        )}
      </p>
      {why && <p className="notice">{why}</p>}
      {value && !why && (
        <>
          {(kind === 'pdf' || kind === 'docx') && <p className="quiet">{words.asWords}</p>}
          <div className="content">{shown(value.text)}</div>
          {value.isCut && <p className="quiet">{words.previewCut}</p>}
        </>
      )}
      {!value && !why && <p className="quiet">{words.loading}</p>}
    </aside>
  );
}

/** The files of a library, one folder at a time, as in the file explorer of a computer. */
export function Explorer({ id, folder }: { id: string; folder: string }) {
  const { value, problem, reload } = useLoaded<LibraryFolder>(
    `/api/libraries/${id}/contents?${new URLSearchParams({ path: folder })}`,
    4000,
  );
  const { work, busy, shown } = useWork(reload);
  const [chosen, setChosen] = useState<LibraryFile>();
  const [adding, setAdding] = useState<'folder' | 'computer'>();
  const [name, setName] = useState('');
  const [over, setOver] = useState(false);
  const [done, setDone] = useState<string>();
  const [sort, setSort] = useState<{ by: Column; down: boolean }>({ by: 'name', down: false });
  const [asked, setAsked] = useState('');
  const [hits, setHits] = useState<LibraryHit[]>();
  useEffect(() => {
    setChosen(undefined);
    setAdding(undefined);
    setHits(undefined);
  }, [folder]);
  /** A file that was found by its words, which opens once its folder is there. */
  const [wanted, setWanted] = useState<string>();
  const found = wanted === undefined ? undefined : value?.files.find(({ path }) => path === wanted);
  useEffect(() => {
    if (!found) return;
    setChosen(found);
    setWanted(undefined);
  }, [found]);

  const at = (path: string) =>
    path === '' ? `#/libraries/${id}` : `#/libraries/${id}/files/${encodeURIComponent(path)}`;
  const parts = folder === '' ? [] : folder.split('/');
  const isOwn = value?.isOwn ?? false;
  const linkedAt = (path: string) => value?.linked.find((one) => one.name === path);
  const linked = parts[0] === undefined ? undefined : linkedAt(parts[0]);
  const here = value?.levels.at(-1)?.folders ?? [];
  const side = value?.levels.map(({ path, folders }) => ({ path, folders })) ?? [];

  const key = (file: LibraryFile): string | number =>
    sort.by === 'kind'
      ? kindOf(file.name)
      : sort.by === 'state'
        ? stateOf(file)
        : sort.by === 'name'
          ? file.name.toLowerCase()
          : file[sort.by];
  const files = [...(value?.files ?? [])].sort((a, b) => {
    const [one, two] = [key(a), key(b)];
    return (one < two ? -1 : one > two ? 1 : 0) * (sort.down ? -1 : 1);
  });

  const add = (given: { file: File; folder: string }[]) =>
    void work(async () => {
      setDone(undefined);
      const good = given.filter(({ file }) => canRead(file.name));
      const made = new Set<string>();
      for (const { file, folder: inner } of good) {
        const steps = inner === '' ? [] : inner.split('/');
        for (let to = 1; to <= steps.length; to++) {
          const path = join(folder, ...steps.slice(0, to));
          if (made.has(path)) continue;
          made.add(path);
          // It may be there from before, and then the files go in it.
          await call(`/api/libraries/${id}/own-folders`, 'POST', { path }).catch(() => {});
        }
        await upload(id, file, join(folder, inner));
      }
      setDone(words.addedFiles(good.length, given.length - good.length));
    });
  const makeFolder = (event: FormEvent) => {
    event.preventDefault();
    void work(async () => {
      await call(`/api/libraries/${id}/own-folders`, 'POST', { path: join(folder, name.trim()) });
      setAdding(undefined);
      setName('');
    });
  };
  const removeFile = (file: LibraryFile) => {
    if (!confirm(words.confirmDeleteFile(file.name))) return;
    void work(async () => {
      const query = new URLSearchParams({ path: file.path });
      await call(`/api/libraries/${id}/file?${query}`, 'DELETE');
      setChosen(undefined);
    });
  };
  const removeFolder = (path: string) => {
    if (!confirm(words.confirmDeleteFolder(path.split('/').at(-1)!))) return;
    void work(() =>
      call(`/api/libraries/${id}/own-folders?${new URLSearchParams({ path })}`, 'DELETE'),
    );
  };
  const search = (event: FormEvent) => {
    event.preventDefault();
    if (asked.trim() === '') return setHits(undefined);
    void work(async () => {
      const query = new URLSearchParams({ words: asked });
      setHits(await call<LibraryHit[]>(`/api/libraries/${id}/search?${query}`));
    });
  };

  const column = (by: Column, label: string) => (
    <th aria-sort={sort.by === by ? (sort.down ? 'descending' : 'ascending') : undefined}>
      <button
        type="button"
        className="plain"
        onClick={() => setSort({ by, down: sort.by === by && !sort.down })}
      >
        {label}
        {sort.by === by && <Icon name={sort.down ? 'down' : 'up'} />}
      </button>
    </th>
  );
  const branch = (level: number): React.ReactNode => {
    const found = side[level];
    if (!found) return null;
    return (
      <ul>
        {found.folders.map((one) => {
          const path = join(found.path, one);
          const isOpen = side[level + 1]?.path === path;
          return (
            <li key={one}>
              <a href={at(path)} aria-current={path === folder ? 'page' : undefined}>
                <Icon name="libraries" /> {one}
              </a>
              {isOpen && branch(level + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div
      className={over ? 'explorer over' : 'explorer'}
      onDragOver={(event) => {
        if (!isOwn || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        setOver(false);
        if (!isOwn) return;
        event.preventDefault();
        void dropped(event).then(add);
      }}
    >
      <form className="find" role="search" onSubmit={search}>
        <input
          type="search"
          aria-label={words.searchLibrary}
          placeholder={words.searchLibrary}
          value={asked}
          onChange={(event) => {
            setAsked(event.target.value);
            if (event.target.value === '') setHits(undefined);
          }}
        />
        <button type="submit" disabled={busy}>
          {words.search}
        </button>
      </form>
      {(problem ?? shown) && (shown || <p className="notice">{problem}</p>)}
      {hits ? (
        <section className="card" aria-label={words.found}>
          <div className="titled">
            <h2>{hits.length > 0 ? words.foundPassages : words.foundNone}</h2>
            <button
              type="button"
              onClick={() => {
                setHits(undefined);
                setAsked('');
              }}
            >
              {words.close}
            </button>
          </div>
          {hits.map(({ path, part }) => (
            <div key={path} className="hit">
              <a
                href={at(path.split('/').slice(0, -1).join('/'))}
                onClick={() => {
                  setHits(undefined);
                  setWanted(path);
                }}
              >
                {path}
              </a>
              <p>{part}</p>
            </div>
          ))}
        </section>
      ) : (
        <>
          <div className="path-bar">
            <div className="path" role="navigation" aria-label={words.libraryPath}>
              <a href={at('')} aria-current={folder === '' ? 'page' : undefined}>
                {words.allFiles}
              </a>
              {parts.map((part, index) => {
                const path = parts.slice(0, index + 1).join('/');
                return (
                  <span key={path}>
                    {' › '}
                    <a href={at(path)} aria-current={path === folder ? 'page' : undefined}>
                      {part}
                    </a>
                  </span>
                );
              })}
            </div>
            {isOwn && (
              <>
                <label className={busy ? 'button off' : 'button'}>
                  <Icon name="up" /> {words.uploadFiles}
                  <input
                    type="file"
                    multiple
                    disabled={busy}
                    accept={accepted}
                    onChange={(event) => {
                      const { target } = event;
                      add([...(target.files ?? [])].map((file) => ({ file, folder: '' })));
                      target.value = '';
                    }}
                  />
                </label>
                <button type="button" onClick={() => setAdding('folder')}>
                  <Icon name="plus" /> {words.newFolder}
                </button>
              </>
            )}
            {folder === '' && (
              <button type="button" onClick={() => setAdding('computer')}>
                <Icon name="libraries" /> {words.connectFolder}
              </button>
            )}
          </div>
          {adding === 'folder' && (
            <form className="card" onSubmit={makeFolder}>
              <label>
                {words.folderName}
                <input
                  required
                  autoFocus
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <button type="submit" disabled={busy}>
                {words.create}
              </button>
              <button type="button" onClick={() => setAdding(undefined)}>
                {words.cancel}
              </button>
            </form>
          )}
          {adding === 'computer' && (
            <div className="card">
              <p className="quiet">{words.libraryFoldersNote}</p>
              <ChooseFolder
                close={() => setAdding(undefined)}
                choose={async (path) => {
                  if (await work(() => call(`/api/libraries/${id}/folders`, 'POST', { path }))) {
                    setAdding(undefined);
                  }
                }}
              />
            </div>
          )}
          {busy && <p role="status">{words.working}</p>}
          {done && !busy && <p role="status">{done}</p>}
          {linked && (
            <p className="quiet">
              {words.onComputer(linked.path)}{' '}
              {linked.problem ??
                (linked.left > 0 && words.readingFiles(linked.files - linked.left, linked.files))}
              {linked.more && ` ${words.tooManyFiles}`}
            </p>
          )}
          <div className={chosen ? 'panes chosen' : 'panes'}>
            <div className="tree" role="navigation" aria-label={words.workFolders}>
              <a href={at('')} aria-current={folder === '' ? 'page' : undefined}>
                <Icon name="libraries" /> {words.allFiles}
              </a>
              {branch(0)}
            </div>
            <div className="card scroll">
              <table className="files">
                <thead>
                  <tr>
                    {column('name', words.fileName)}
                    {column('kind', words.fileKind)}
                    {column('bytes', words.fileSize)}
                    {column('state', words.fileState)}
                  </tr>
                </thead>
                <tbody>
                  {here.map((one) => {
                    const path = join(folder, one);
                    const computer = folder === '' ? linkedAt(one) : undefined;
                    return (
                      <tr key={`folder ${one}`}>
                        <td>
                          <a href={at(path)}>
                            <Icon name="libraries" /> {one}
                          </a>
                        </td>
                        <td>{computer ? words.computerFolder : words.folder}</td>
                        <td>{computer && words.files(computer.files)}</td>
                        <td>
                          {computer?.problem && (
                            <span className="badge bad">{words.fileStates.unread}</span>
                          )}
                          {isOwn && !computer && (
                            <button
                              type="button"
                              className="plain"
                              aria-label={words.remove(one)}
                              onClick={() => removeFolder(path)}
                            >
                              <Icon name="trash" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {files.map((file) => (
                    <tr key={file.path} aria-selected={chosen?.path === file.path}>
                      <td>
                        <button type="button" className="plain" onClick={() => setChosen(file)}>
                          <Icon name="document" /> {file.name}
                        </button>
                      </td>
                      <td>{kindOf(file.name).toUpperCase()}</td>
                      <td>{size(file.bytes)}</td>
                      <td>
                        <span
                          className={
                            { ready: 'badge good', reading: 'badge', unread: 'badge bad' }[
                              stateOf(file)
                            ]
                          }
                          title={file.problem}
                        >
                          {words.fileStates[stateOf(file)]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {value && here.length + files.length === 0 && (
                <p className="quiet nothing">{isOwn ? words.dropHere : words.emptyFolder}</p>
              )}
              {value && value.others > 0 && (
                <p className="quiet nothing">{words.otherFiles(value.others)}</p>
              )}
            </div>
            {chosen && (
              <Preview
                key={chosen.path}
                id={id}
                file={chosen}
                close={() => setChosen(undefined)}
                {...(isOwn && { remove: () => removeFile(chosen) })}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
