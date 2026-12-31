import type { Agent, ChatFile, Gateway, PluginForm, Skill } from '@netro-runtime/contracts';
import type { ArtefactAccess, LibraryFolder, LibraryView, Memories } from '@netrobot/api';
import { Fragment, type ReactNode, useContext, useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { MainId } from './Avatar.js';
import { Copy } from './Copy.js';
import { Drop } from './Drop.js';
import { Folders } from './Folders.js';
import { Icon } from './Icon.js';
import { upload } from './Libraries.js';
import { Reply } from './Reply.js';
import { words } from './words.js';
import { served } from './base.js';

/** What stays beside the chat. On a phone it lies over it. */
export function Pane(props: {
  title: ReactNode;
  tools?: ReactNode;
  close(): void;
  children: ReactNode;
}) {
  const { close } = props;
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [close]);
  return (
    <aside className="pane">
      <header>
        <h2>{props.title}</h2>
        {props.tools}
        <button
          type="button"
          className="plain"
          aria-label={words.close}
          title={words.close}
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="content">{props.children}</div>
    </aside>
  );
}

const endingOf = (name: string) => name.split('.').at(-1)!.toLowerCase();
const largestShown = 1_000_000;

/** Whether the pane can show it. Anything else can only be downloaded. */
export const canShow = ({ name, type, bytes }: ChatFile) =>
  bytes <= largestShown &&
  (/^text\/|^application\/(json|xml)\b/.test(type) ||
    /^(md|markdown|txt|csv|tsv|json|ya?ml|log)$/.test(endingOf(name)));

/** The rows of a CSV or TSV file. A field in quotes can hold commas, line ends and quotes. */
export function rowsOf(text: string, between = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field);
    if (row.length > 1 || field !== '') rows.push(row);
    row = [];
    field = '';
  };
  for (let at = 0; at < text.length; at++) {
    const letter = text[at]!;
    if (quoted) {
      if (letter !== '"') field += letter;
      else if (text[at + 1] === '"') field += text[at++]!;
      else quoted = false;
    } else if (letter === '"' && field === '') quoted = true;
    else if (letter === between) {
      row.push(field);
      field = '';
    } else if (letter === '\n') endRow();
    else if (letter !== '\r') field += letter;
  }
  endRow();
  return rows;
}

/** As code, whatever is in it. */
function asCode(text: string, language: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(({ length }) => length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

const mostRows = 500;

function Shown({ name, text, source }: { name: string; text: string; source: boolean }) {
  const ending = endingOf(name);
  if (!source && /^(md|markdown)$/.test(ending)) return <Reply text={text} />;
  if (!source && /^[ct]sv$/.test(ending)) {
    const [head = [], ...rows] = rowsOf(text, ending === 'tsv' ? '\t' : ',');
    return (
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {head.map((field, at) => (
                <th key={at}>{field}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, mostRows).map((row, at) => (
              <tr key={at}>
                {row.map((field, place) => (
                  <td key={place}>{field}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > mostRows && <p className="quiet">{words.moreRows(rows.length)}</p>}
      </div>
    );
  }
  if (ending === 'txt' || ending === 'log') return <p className="as-is">{text}</p>;
  return <Reply text={asCode(text, ending)} />;
}

/** Puts a copy of a file in one of the libraries. */
function SaveToLibrary({ file, text }: { file: ChatFile; text: string | undefined }) {
  const libraries = useLoaded<LibraryView[]>('/api/libraries');
  const [said, setSaid] = useState<string>();
  const save = async ({ id, name }: LibraryView) => {
    setSaid(words.working);
    try {
      await upload(id, new File([text!], file.name, { type: file.type }));
      setSaid(words.savedTo(name));
    } catch (error) {
      setSaid((error as Error).message);
    }
  };
  return (
    <Drop icon="libraries" label={words.saveToLibrary} compact onOpen={() => setSaid(undefined)}>
      {said ? (
        <p role="status">{said}</p>
      ) : (
        <>
          <p className="quiet">{words.saveToLibrary}</p>
          {libraries.value?.length === 0 && <a href="#/libraries">{words.newLibrary}</a>}
          {libraries.value?.map((library) => (
            <button
              key={library.id}
              type="button"
              className="plain"
              disabled={text === undefined}
              onClick={() => void save(library)}
            >
              {library.name}
            </button>
          ))}
        </>
      )}
    </Drop>
  );
}

/** One file of the chat, in any of its versions. */
export function FilePane(props: { files: ChatFile[]; id: string; close(): void }) {
  const { files, close } = props;
  const opened = files.find(({ id }) => id === props.id);
  const versions = files.filter(
    ({ name, version }) => version !== undefined && name === opened?.name,
  );
  const [chosen, setChosen] = useState<string>();
  const [source, setSource] = useState(false);
  const file = versions.find(({ id }) => id === chosen) ?? opened;
  const fileId = file?.id;
  const [read, setRead] = useState<{ id: string; text?: string; problem?: string }>();
  // Another one was opened.
  useEffect(() => setChosen(undefined), [props.id]);
  useEffect(() => {
    if (!fileId) return;
    let left = false;
    const load = async () => {
      const response = await fetch(`/api/files/${fileId}`);
      if (!response.ok) throw new Error(words.failed);
      return response.text();
    };
    load().then(
      (text) => !left && setRead({ id: fileId, text }),
      () => !left && setRead({ id: fileId, problem: words.unreachable }),
    );
    return () => {
      left = true;
    };
  }, [fileId]);
  if (!file) return null;
  const text = read?.id === file.id ? read.text : undefined;
  const twoWays = /^(md|markdown|csv|tsv)$/.test(endingOf(file.name));
  return (
    <Pane
      title={file.name}
      close={close}
      tools={
        <>
          {versions.length > 1 && (
            <select
              aria-label={words.version}
              value={file.id}
              onChange={(event) => setChosen(event.target.value)}
            >
              {versions.toReversed().map(({ id, version }) => (
                <option key={id} value={id}>
                  {words.versionNumber(version!)}
                </option>
              ))}
            </select>
          )}
          {twoWays && (
            <button
              type="button"
              className="plain"
              aria-pressed={source}
              aria-label={words.showSource}
              title={words.showSource}
              onClick={() => setSource(!source)}
            >
              <Icon name="source" />
            </button>
          )}
          <Copy text={() => text ?? ''} />
          <a
            className="button plain"
            href={served(`/api/files/${file.id}`)}
            download={file.name}
            aria-label={words.downloadFile}
            title={words.downloadFile}
          >
            <Icon name="download" />
          </a>
          <SaveToLibrary file={file} text={text} />
        </>
      }
    >
      {read?.id === file.id && read.problem && (
        <p className="notice" role="alert">
          {read.problem}
        </p>
      )}
      {text !== undefined && <Shown name={file.name} text={text} source={source} />}
    </Pane>
  );
}

interface Choice {
  id: string;
  name: string;
  about?: ReactNode;
  /** More to choose about it, once it is ticked. */
  more?: ReactNode;
}

/** The gateway of Netro, which can change NetroBot itself. No other agent can have it. */
export const isManaging = ({ tools }: Pick<Gateway, 'tools'>) =>
  tools.some(({ pluginId }) => pluginId === 'netrobot-manage');

/** The part of a library that an agent may use: all of it, or one folder at any depth. */
export function FolderOf(props: { libraryId: string; folder: string; choose(path: string): void }) {
  const { libraryId, folder, choose } = props;
  const { value, problem } = useLoaded<LibraryFolder>(
    `/api/libraries/${libraryId}/contents?path=${encodeURIComponent(folder)}`,
  );
  const parts = folder === '' ? [] : folder.split('/');
  return (
    <div className="folder-of">
      {value?.levels
        .filter(({ folders }, at) => folders.length > 0 || parts[at])
        .map(({ path, folders }, at) => (
          <select
            key={path}
            aria-label={words.whichFolder}
            value={parts[at] ?? ''}
            onChange={(event) =>
              choose([...parts.slice(0, at), event.target.value].filter(Boolean).join('/'))
            }
          >
            <option value="">
              {at === 0 ? words.wholeLibrary : words.allInFolder(parts[at - 1]!)}
            </option>
            {folders.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        ))}
      {problem && (
        <span className="notice">
          {words.folderGone(folder)}{' '}
          <button type="button" className="plain" onClick={() => choose('')}>
            {words.wholeLibrary}
          </button>
        </span>
      )}
    </div>
  );
}

/** One kind of thing an agent can be given, with a tick for each that it has. */
export function Choices(props: {
  title: string;
  about: string;
  /** Where these are made and changed, if the person may go there now. */
  link?: string;
  all: Choice[] | undefined;
  chosen: string[];
  none: string;
  disabled?: boolean;
  choose(ids: string[]): void;
}) {
  const { title, about, link, all, chosen, none, disabled, choose } = props;
  return (
    <fieldset disabled={disabled}>
      <legend>
        {title} {all && <span className="badge">{chosen.length}</span>}
        {link && <a href={link}>{words.manage}</a>}
      </legend>
      <p className="quiet">{about}</p>
      {all?.length === 0 && <p className="quiet">{none}</p>}
      {all?.map(({ id, name, about, more }) => (
        <Fragment key={id}>
          <label className="check">
            <input
              type="checkbox"
              checked={chosen.includes(id)}
              onChange={(event) =>
                choose(event.target.checked ? [...chosen, id] : chosen.filter((one) => one !== id))
              }
            />
            <span>
              {name}
              {about && <span className="about">{about}</span>}
            </span>
          </label>
          {more && chosen.includes(id) && more}
        </Fragment>
      ))}
    </fieldset>
  );
}

/** What an agent may do with artefacts. */
export function ArtefactChoice(props: {
  value: 'none' | 'read' | 'write';
  disabled?: boolean;
  choose(value: 'none' | 'read' | 'write'): void;
}) {
  return (
    <fieldset disabled={props.disabled}>
      <legend>{words.artefacts}</legend>
      <p className="quiet">{words.artefactsAbout}</p>
      {(['none', 'read', 'write'] as const).map((one) => (
        <label key={one} className="check">
          <input type="radio" checked={props.value === one} onChange={() => props.choose(one)} />
          {words.artefactAccess[one]}
        </label>
      ))}
    </fieldset>
  );
}

export type AgentPart = 'gateways' | 'libraries' | 'memories' | 'skills';

/** What an agent is connected to. Each tick counts at once. */
export function AgentParts(props: { agent: Agent; parts: AgentPart[]; reload(): Promise<void> }) {
  const { agent, parts, reload } = props;
  const mainId = useContext(MainId);
  const gateways = useLoaded<Gateway[]>('/api/gateways');
  const plugins = useLoaded<PluginForm[]>('/api/plugins');
  const libraries = useLoaded<LibraryView[]>('/api/libraries');
  const artefacts = useLoaded<ArtefactAccess>('/api/artefacts/access');
  const memories = useLoaded<Memories>('/api/memories');
  const skills = useLoaded<Skill[]>('/api/skills');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  const save = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem((error as Error).message);
    }
    await Promise.all([reload(), libraries.reload(), artefacts.reload()]);
    setBusy(false);
  };
  const change = (part: Partial<Agent>) =>
    void save(() => call(`/api/agents/${agent.id}`, 'PATCH', part));
  /** Leaves out what was deleted since, which the agent may still name. */
  const having = (ids: string[], all: { id: string }[] | undefined) =>
    all ? ids.filter((id) => all.some((one) => one.id === id)) : ids;

  /** Its own memory first, which has the same id for every agent. */
  const places = memories.value && [
    { id: 'own', name: words.ownMemory },
    ...memories.value.places.filter(
      ({ id, kind }) => id !== agent.id && id !== mainId && kind !== 'project',
    ),
  ];

  const offered = gateways.value?.filter((one) => agent.id === mainId || !isManaging(one));
  const given = (libraries.value ?? [])
    .filter(({ agentIds }) => agentIds.includes(agent.id))
    .map(({ id }) => id);
  const giveLibraries = (libraryIds: string[], folders: { [id: string]: string } = {}) =>
    void save(() => call(`/api/agents/${agent.id}/libraries`, 'PUT', { libraryIds, folders }));

  const pluginName = (id: string) => plugins.value?.find((plugin) => plugin.id === id)?.name ?? id;
  const failed =
    problem ?? gateways.problem ?? libraries.problem ?? memories.problem ?? skills.problem;
  return (
    <>
      {failed && (
        <p className="notice" role="alert">
          {failed}
        </p>
      )}
      {parts.includes('gateways') && (
        <>
          {' '}
          <Choices
            title={words.gateways}
            about={words.gatewaysAbout}
            link="#/gateways"
            none={words.noGateway}
            all={offered?.map(({ id, name, tools }) => ({
              id,
              name,
              about: tools
                .map(({ pluginId }) => pluginName(pluginId))
                .filter((tool) => tool !== name)
                .join(', '),
            }))}
            chosen={having(agent.gatewayIds, offered)}
            disabled={busy}
            choose={(gatewayIds) => change({ gatewayIds })}
          />
        </>
      )}
      {parts.includes('libraries') && (
        <>
          {' '}
          <Choices
            title={words.libraries}
            about={words.librariesAbout}
            link="#/libraries"
            none={words.noLibraries}
            all={libraries.value?.map(({ id, name, files, folders, agentFolders }) => ({
              id,
              name,
              about: words.files(
                files.length + folders.reduce((sum, folder) => sum + folder.files, 0),
              ),
              more: (
                <FolderOf
                  libraryId={id}
                  folder={agentFolders[agent.id] ?? ''}
                  choose={(folder) => giveLibraries(given, { [id]: folder })}
                />
              ),
            }))}
            chosen={given}
            disabled={busy}
            choose={giveLibraries}
          />
          {artefacts.value && (
            <ArtefactChoice
              value={artefacts.value[agent.id] ?? 'none'}
              disabled={busy}
              choose={(access) =>
                void save(() => call(`/api/agents/${agent.id}/artefacts`, 'PUT', { access }))
              }
            />
          )}
          <Folders key={agent.id} agentId={agent.id} />
        </>
      )}
      {parts.includes('memories') && (
        <>
          {' '}
          <Choices
            title={words.memories}
            about={words.memoriesNote}
            link="#/memories"
            none=""
            all={places}
            chosen={having(agent.memoryIds ?? ['own', 'shared'], places)}
            disabled={busy}
            choose={(memoryIds) => change({ memoryIds })}
          />
        </>
      )}
      {parts.includes('skills') && (
        <>
          {' '}
          <Choices
            title={words.skills}
            about={words.skillsAbout}
            link="#/skills"
            none={words.noSkills}
            all={skills.value?.map(({ id, name, description }) => ({
              id,
              name,
              about: description,
            }))}
            chosen={having(agent.skillIds, skills.value)}
            disabled={busy}
            choose={(skillIds) => change({ skillIds })}
          />
        </>
      )}
    </>
  );
}

/** The same beside the chat. Netro uses every memory, and only Netro has skills. */
export function AgentPane(props: { agent: Agent; reload(): Promise<void>; close(): void }) {
  const { agent, reload, close } = props;
  const main = agent.id === useContext(MainId);
  return (
    <Pane title={words.connectedTo(agent.name)} close={close}>
      <AgentParts
        agent={agent}
        parts={['gateways', 'libraries', main ? 'skills' : 'memories']}
        reload={reload}
      />
      <a className="button" href={`#/agent/${agent.id}`}>
        <Icon name="edit" /> {words.editAgent}
      </a>
    </Pane>
  );
}
