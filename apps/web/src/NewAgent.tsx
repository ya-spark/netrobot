import type { Agent, Template, ToolServer } from '@netro-runtime/contracts';
import type {
  ProviderModels,
  AgentDraft,
  AgentIdea,
  AgentPack,
  AgentSetting,
  CatalogueEntry,
  GatewayView,
  LibraryView,
  Memories,
} from '@netrobot/api';
import { type ReactNode, useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Avatar } from './Avatar.js';
import { Icon } from './Icon.js';
import { Choices, ArtefactChoice, FolderOf, isManaging } from './Pane.js';
import { Reply } from './Reply.js';
import { Problem, useAct } from './Screens.js';
import { words } from './words.js';

/** An agent while the person makes it. It is kept until they create it or throw it away. */
export interface Making extends Omit<AgentDraft, 'settings' | 'schedule' | 'model' | 'libraryIds'> {
  /** Until the person chooses, it has what every agent starts with. */
  model?: AgentDraft['model'];
  libraryIds?: string[];
  /** The tools it asks for, by the id of their plugin. */
  needs: { id: string; name: string }[];
  settings: AgentSetting[];
  schedule?: { cron: string; task: string };
  withSchedule: boolean;
}

type Step = keyof typeof words.newAgentSteps;

const kept = 'new-agent';
/** Set while the person is away to sign in to a service. */
const away = 'new-agent-away';

const blank: Making = {
  ...{ name: '', role: '', instructions: '', gatewayIds: [], settings: [] },
  ...{ memoryIds: ['own', 'shared'], needs: [], withSchedule: true },
};

function load(): Making | undefined {
  try {
    const saved = sessionStorage.getItem(kept);
    return saved === null ? undefined : { ...blank, ...(JSON.parse(saved) as Making) };
  } catch {
    return undefined;
  }
}
const keep = (making: Making | undefined) =>
  making ? sessionStorage.setItem(kept, JSON.stringify(making)) : sessionStorage.removeItem(kept);

/** The steps for this agent. One that asks for nothing has no step for that. */
export const stepsOf = ({ settings }: Pick<Making, 'settings'>): Step[] => [
  ...(['start', 'who', 'model', 'tools', 'memory'] as const),
  ...(settings.length > 0 ? (['settings'] as const) : []),
  'try',
];

/** What someone else made, ready to look through. It has no tools until the person gives some. */
export const fromPack = (pack: AgentPack): Making => ({
  ...blank,
  name: pack.name,
  role: pack.role,
  instructions: pack.prompt,
  needs: pack.tools,
  settings: pack.settings,
  ...(pack.avatar && { avatar: pack.avatar }),
  ...(pack.schedule && { schedule: pack.schedule }),
});

/** What an agent has if the person chooses nothing else. */
export type Usual = Pick<AgentDraft, 'model' | 'libraryIds'>;

/**
 * OpenAI, or else the first platform that works, which then chooses the model for each task
 * itself. And the library that came with NetroBot.
 */
export function usualOf(
  providers: ProviderModels[],
  libraries: Pick<LibraryView, 'id' | 'isDefault'>[],
): Partial<Usual> {
  const works = providers.filter(({ problem, models }) => !problem && models.length > 0);
  const found = works.find(({ pluginId }) => pluginId === 'openai') ?? works[0];
  return {
    ...(found && { model: { pluginId: found.pluginId, model: 'auto' } }),
    libraryIds: libraries.filter(({ isDefault }) => isDefault).map(({ id }) => id),
  };
}

/** What the server gets. */
export const draftOf = (making: Making, timeZone: string, usual: Usual): AgentDraft => {
  const { needs: _, settings, schedule, withSchedule, newMemory, libraryFolders, ...rest } = making;
  const { model = usual.model, libraryIds = usual.libraryIds } = making;
  const folders = Object.entries(libraryFolders ?? {}).filter(
    ([id, folder]) => folder && libraryIds.includes(id),
  );
  return {
    ...rest,
    ...{ model, libraryIds },
    ...(folders.length > 0 && { libraryFolders: Object.fromEntries(folders) }),
    ...(newMemory?.trim() && { newMemory: newMemory.trim() }),
    settings: settings.map(({ label, value = '' }) => ({ label, value })),
    ...(schedule && withSchedule && { schedule: { ...schedule, timeZone } }),
  };
};

/** The first gateway with each of these tools. The default one comes first. */
const having = (gateways: GatewayView[] | undefined, ids: string[]) => [
  ...new Set(
    ids.flatMap(
      (id) =>
        gateways?.find(({ tools }) => tools.some(({ pluginId }) => pluginId === id))?.id ?? [],
    ),
  ),
];

/** Someone who comes back from signing in to a service goes on where they were. */
export function comeBack(): void {
  const [screen, outcome] = location.hash.replace(/^#\/?/, '').split('/');
  if (screen !== 'gateways' || sessionStorage.getItem(away) === null) return;
  sessionStorage.removeItem(away);
  if (load()) location.replace(`#/new-agent/tools${outcome ? '/not-connected' : ''}`);
}

/** Says on other screens that an agent is not finished. */
export function Unfinished() {
  const [making, setMaking] = useState(load);
  if (!making?.name) return null;
  return (
    <p className="notice still">
      {words.stillMaking(making.name)} <a href="#/new-agent/who">{words.carryOnButton}</a>
      <button
        type="button"
        className="plain"
        onClick={() => {
          if (!confirm(words.confirmThrowAway(making.name))) return;
          keep(undefined);
          setMaking(undefined);
        }}
      >
        {words.throwAway}
      </button>
    </p>
  );
}

const Face = ({ making }: { making: Pick<Making, 'name' | 'avatar'> }) => (
  <Avatar
    agent={{ id: 'new', name: making.name || '?', ...(making.avatar && { avatar: making.avatar }) }}
  />
);

function PackCard({ pack, id }: { pack: AgentPack; id: string }) {
  return (
    <article className="card pick">
      <h3>
        <Face making={pack} /> {pack.name}
      </h3>
      <p>{pack.about ?? pack.role}</p>
      <p className="quiet">
        {pack.author && `${words.byAuthor(pack.author)}. `}
        {pack.tools.length > 0
          ? words.needsTools(pack.tools.map(({ name }) => name))
          : words.noNeeds}
        {pack.schedule && `. ${words.worksAlone}`}.
      </p>
      <a
        className="button"
        href={`#/new-agent/start/${id}`}
        aria-label={`${words.addThis} ${pack.name}`}
      >
        {words.addThis}
      </a>
    </article>
  );
}

/** The agents that others made, for anyone to add. */
export function Catalogue() {
  const { value, problem } = useLoaded<CatalogueEntry[]>('/api/catalogue');
  return (
    <>
      <p className="quiet">{words.agentsToAddNote}</p>
      <Problem text={problem} />
      <div className="picks">
        {value?.map(({ id, pack }) => (
          <PackCard key={id} id={id} pack={pack} />
        ))}
      </div>
      <a className="button" href="#/new-agent/start/import">
        {words.importAgent}
      </a>
    </>
  );
}

async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/** Everything in an agent someone else made, read before it is used. */
function ReadPack({ pack, use }: { pack: AgentPack; use(making: Making): void }) {
  return (
    <div className="card">
      <h2>
        <Face making={pack} /> {pack.name}
      </h2>
      <p>{pack.about ?? pack.role}</p>
      <p className="quiet">{words.writtenBy(pack.author)}</p>
      {pack.warnings.map((warning) => (
        <p key={warning} className="notice">
          {warning}
        </p>
      ))}
      <pre>{pack.shown}</pre>
      {pack.skills.map((skill) => (
        <details key={skill.name}>
          <summary>{words.withSkill(skill.name)}</summary>
          <pre>{skill.text}</pre>
          {skill.files.map((file) => (
            <pre key={file.path}>
              {file.path}
              {'\n'}
              {file.text ?? words.notText}
            </pre>
          ))}
        </details>
      ))}
      {pack.tools.length > 0 && <p>{words.needsTools(pack.tools.map(({ name }) => name))}.</p>}
      <button type="button" className="primary" onClick={() => use(fromPack(pack))}>
        {words.useAgent}
      </button>
    </div>
  );
}

function Import({ use }: { use(making: Making): void }) {
  const [link, setLink] = useState('');
  const [pack, setPack] = useState<AgentPack>();
  const { act, problem } = useAct();
  const read = (from: () => Promise<object>) =>
    void act(async () => {
      setPack(undefined);
      setPack(await call<AgentPack>('/api/packs/read', 'POST', await from()));
    });
  return (
    <>
      <h2>{words.importAgent}</h2>
      <p className="quiet">{words.importAgentNote}</p>
      <div className="card">
        <label>
          {words.agentFile}
          <input
            type="file"
            accept=".md,.zip"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) read(async () => ({ name: file.name, file: await base64(file) }));
            }}
          />
        </label>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            read(async () => ({ link }));
          }}
        >
          <label>
            {words.skillLink}
            <input type="url" required value={link} onChange={(e) => setLink(e.target.value)} />
          </label>
          <button type="submit">{words.readIt}</button>
        </form>
        <Problem text={problem} />
      </div>
      {pack && <ReadPack pack={pack} use={use} />}
    </>
  );
}

/** What each template uses, and when it would work by itself. */
const templateUses: Record<string, { tools: string[]; cron?: string; task?: string }> = {
  inbox: { tools: ['gmail'] },
  'job-search': { tools: ['web'], cron: '0 9 * * 1', task: words.jobSearchTask },
  'daily-briefing': { tools: ['gmail'], cron: '0 8 * * *', task: words.briefingTask },
};

interface StartProps {
  from: string | undefined;
  making: Making | undefined;
  gateways: GatewayView[] | undefined;
  names: (id: string) => string;
  use(making: Making): void;
}

function Start({ from, making, gateways, names, use }: StartProps) {
  const catalogue = useLoaded<CatalogueEntry[]>('/api/catalogue');
  const templates = useLoaded<Template[]>('/api/templates');
  const [wish, setWish] = useState('');
  const [writing, setWriting] = useState(false);
  const { act, problem } = useAct();

  /** Another start would lose what they typed. */
  const begin = (next: Making) => {
    if (making?.name && !confirm(words.confirmThrowAway(making.name))) return;
    use(next);
  };
  if (from === 'import') return <Import use={begin} />;
  if (from) {
    const found = catalogue.value?.find(({ id }) => id === from);
    return found ? (
      <ReadPack pack={found.pack} use={begin} />
    ) : (
      <Problem text={catalogue.problem} />
    );
  }
  const write = () =>
    void act(async () => {
      setWriting(true);
      try {
        const idea = await call<AgentIdea>('/api/agents/draft', 'POST', { wish });
        const { tools, ...rest } = idea;
        const gatewayIds = having(
          gateways,
          tools.map(({ id }) => id),
        );
        begin({ ...blank, ...rest, needs: tools, gatewayIds });
      } finally {
        setWriting(false);
      }
    });
  return (
    <>
      <p className="quiet">{words.startNote}</p>
      {making?.name && (
        <p className="notice">
          {words.stillMaking(making.name)} <a href="#/new-agent/who">{words.carryOnButton}</a>
        </p>
      )}
      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          write();
        }}
      >
        <label>
          {words.describe}
          <textarea
            rows={3}
            required
            maxLength={5000}
            value={wish}
            placeholder={words.describeExample}
            onChange={(event) => setWish(event.target.value)}
          />
        </label>
        <button type="submit" disabled={writing}>
          {writing ? words.writingIt : words.writeIt}
        </button>
        <span className="quiet">{words.describeNote}</span>
        <Problem text={problem} />
      </form>
      <h2>{words.agentsToAdd}</h2>
      <p className="quiet">{words.agentsToAddNote}</p>
      <div className="picks">
        {catalogue.value?.map(({ id, pack }) => (
          <PackCard key={id} id={id} pack={pack} />
        ))}
      </div>
      <p>
        <a href="#/new-agent/start/import">{words.importAgent}</a>
      </p>
      <h2>{words.fromTemplate}</h2>
      <div className="picks small">
        {templates.value?.map((template) => (
          <button
            key={template.templateId}
            type="button"
            className="pick"
            onClick={() => {
              const { tools = [], cron, task } = templateUses[template.templateId] ?? {};
              begin({
                ...blank,
                name: template.name,
                role: template.role,
                instructions: template.instructions,
                ...(template.avatar && { avatar: template.avatar }),
                needs: tools.map((id) => ({ id, name: names(id) })),
                gatewayIds: having(gateways, tools),
                ...(cron && task && { schedule: { cron, task } }),
              });
            }}
          >
            <strong>{template.name}</strong>
            <span className="quiet">{template.role}</span>
          </button>
        ))}
        <button type="button" className="pick" onClick={() => begin(blank)}>
          <strong>{words.fromBlank}</strong>
          <span className="quiet">{words.fromBlankNote}</span>
        </button>
      </div>
    </>
  );
}

const faces = [
  ...['🤖', '🦉', '🦊', '🐝', '📚', '✍️', '📈', '💼', '🧾', '📬', '🗓️', '🔎'],
  ...['🏡', '🧳', '🥗', '🏃', '🎨', '🎵', '🛠️', '💡', '🌱', '⚖️', '🩺', '🎓'],
];

/** Which AI it thinks with. A platform has to be chosen. The model can be left to it. */
function Ai(props: PartProps & { providers: ProviderModels[] | undefined; usual: Partial<Usual> }) {
  const { making, change, providers, usual } = props;
  const model = making.model ?? usual.model;
  const chosen = providers?.find(({ pluginId }) => pluginId === model?.pluginId);
  return (
    <div className="card">
      <fieldset>
        <legend>{words.platform}</legend>
        <p className="quiet">{words.agentPlatformNote}</p>
        <div className="platforms">
          {providers?.map(({ pluginId, name, models, problem }) => {
            const off = problem !== undefined || models.length === 0;
            return (
              <label key={pluginId} className={off ? 'check off' : 'check'}>
                <input
                  type="radio"
                  name="platform"
                  disabled={off}
                  checked={model?.pluginId === pluginId}
                  onChange={() => change({ model: { pluginId, model: 'auto' } })}
                />
                <span>
                  {name}
                  <span className="about">
                    {off ? <a href="#/plugins">{words.connectPlatform}</a> : words.platformReady}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
        {providers && !usual.model && (
          <p className="notice">
            {words.noPlatform} <a href="#/plugins">{words.plugins}</a>
          </p>
        )}
      </fieldset>
      {chosen && model && (
        <label>
          {words.model}
          <select
            value={model.model}
            onChange={(event) =>
              change({ model: { pluginId: model.pluginId, model: event.target.value } })
            }
          >
            <option value="auto">{words.autoModel}</option>
            {chosen.models
              .filter(({ id }) => id !== 'auto')
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
          {model.model === 'auto' && <span className="quiet">{words.autoModelNote}</span>}
        </label>
      )}
    </div>
  );
}

interface PartProps {
  making: Making;
  change(part: Partial<Making>): void;
}

function Who({ making, change }: PartProps) {
  return (
    <div className="card">
      <div className="fields">
        <label>
          {words.agentName}
          <input
            maxLength={60}
            value={making.name}
            onChange={(event) => change({ name: event.target.value })}
          />
        </label>
        <label>
          {words.role}
          <input
            maxLength={200}
            placeholder={words.roleNote}
            value={making.role}
            onChange={(event) => change({ role: event.target.value })}
          />
        </label>
      </div>
      <fieldset>
        <legend>{words.avatar}</legend>
        <div className="faces">
          {faces.map((face) => (
            <button
              key={face}
              type="button"
              aria-pressed={making.avatar === face}
              onClick={() => change({ avatar: making.avatar === face ? '' : face })}
            >
              {face}
            </button>
          ))}
          <input
            aria-label={words.otherPicture}
            placeholder={words.otherPicture}
            maxLength={16}
            value={faces.includes(making.avatar ?? '') ? '' : (making.avatar ?? '')}
            onChange={(event) => change({ avatar: event.target.value })}
          />
        </div>
      </fieldset>
      <label>
        {words.instructions}
        <span className="quiet">{words.instructionsNote}</span>
        <textarea
          rows={12}
          value={making.instructions}
          onChange={(event) => change({ instructions: event.target.value })}
        />
      </label>
    </div>
  );
}

/** A tool it asks for: whether it has it, and what is left to do for that. */
function Need(props: {
  need: Making['needs'][number];
  making: Making;
  gateways: GatewayView[];
  servers: ToolServer[];
}) {
  const { need, making, gateways, servers } = props;
  const { act, problem } = useAct();
  const signIn = servers.find(({ id }) => id === need.id)?.signIn;
  const linkIn = ({ tools }: GatewayView) => tools.find(({ pluginId }) => pluginId === need.id);
  const all = gateways.filter(linkIn);
  const mine = all.filter(({ id }) => making.gatewayIds.includes(id));
  // Any one that works is enough.
  const ready = mine.some((gateway) => !signIn || linkIn(gateway)!.signInId !== undefined);
  const [first] = mine;
  let state: ReactNode;
  if (all.length === 0) {
    state = (
      <>
        {words.toolNowhere} <a href="#/gateways">{words.openGateways}</a>
      </>
    );
  } else if (!first) state = words.toolIn(all.map(({ name }) => name));
  else if (ready) state = <span className="badge good">{words.toolReady}</span>;
  else {
    const connect = () =>
      void act(async () => {
        const path = `/api/servers/${need.id}/sign-in?gatewayId=${encodeURIComponent(first.id)}`;
        const { url } = await call<{ url: string }>(path, 'POST');
        sessionStorage.setItem(away, 'yes');
        location.href = url;
      });
    state = (
      <>
        {words.toolSignIn}{' '}
        {signIn?.kind === 'oauth' && signIn.hasKey ? (
          <button type="button" onClick={connect}>
            {words.connectTool(need.name)}
          </button>
        ) : (
          <a href={`#/gateways/${first.id}/tool/${need.id}`}>{words.setUpTool}</a>
        )}
      </>
    );
  }
  return (
    <li>
      <strong>{words.asksForTool(need.name)}.</strong> {state}
      <Problem text={problem} />
    </li>
  );
}

function Uses(
  props: PartProps & {
    gateways: GatewayView[] | undefined;
    libraries: LibraryView[] | undefined;
    usual: Partial<Usual>;
    failed: boolean;
  },
) {
  const { making, change, gateways, libraries, usual, failed } = props;
  const servers = useLoaded<ToolServer[]>('/api/servers');
  const toolName = (id: string) => servers.value?.find((server) => server.id === id)?.name ?? id;
  return (
    <div className="card">
      {failed && <Problem text={words.signInBack} />}
      {making.needs.length > 0 && gateways && servers.value && (
        <ul className="needs">
          {making.needs.map((need) => (
            <Need
              key={need.id}
              need={need}
              making={making}
              gateways={gateways}
              servers={servers.value!}
            />
          ))}
        </ul>
      )}
      <Choices
        title={words.gateways}
        about={words.gatewaysAbout}
        none={words.noGateway}
        all={gateways?.map(({ id, name, tools }) => ({
          id,
          name,
          about: tools.map(({ pluginId }) => toolName(pluginId)).join(', '),
        }))}
        chosen={making.gatewayIds}
        choose={(gatewayIds) => change({ gatewayIds })}
      />
      <Choices
        title={words.libraries}
        about={words.librariesAbout}
        none={words.noLibraries}
        all={libraries?.map(({ id, name }) => ({
          id,
          name,
          more: (
            <FolderOf
              libraryId={id}
              folder={making.libraryFolders?.[id] ?? ''}
              choose={(folder) =>
                change({ libraryFolders: { ...making.libraryFolders, [id]: folder } })
              }
            />
          ),
        }))}
        chosen={making.libraryIds ?? usual.libraryIds ?? []}
        choose={(libraryIds) => change({ libraryIds })}
      />
      <ArtefactChoice
        value={making.artefacts ?? 'none'}
        choose={(value) => change({ artefacts: value === 'none' ? undefined : value })}
      />
      <Problem text={servers.problem} />
    </div>
  );
}

function Remembers(props: PartProps & { places: Memories['places'] | undefined }) {
  const { making, change, places } = props;
  return (
    <div className="card">
      <Choices
        title={words.memories}
        about={words.memoriesNote}
        none=""
        all={places}
        chosen={making.memoryIds}
        choose={(memoryIds) => change({ memoryIds })}
      />
      <label>
        {words.newMemory} <span className="quiet">{words.newMemoryNote}</span>
        <input
          maxLength={60}
          value={making.newMemory ?? ''}
          onChange={(event) => change({ newMemory: event.target.value })}
        />
      </label>
    </div>
  );
}

function FillIn({ making, change }: PartProps) {
  const set = (id: string, value: string) =>
    change({ settings: making.settings.map((one) => (one.id === id ? { ...one, value } : one)) });
  return (
    <div className="card">
      <p className="quiet">{words.fillInNote}</p>
      {making.settings.map(({ id, label, type, options, help, value = '' }) => (
        <label key={id}>
          {label}
          {type === 'choice' ? (
            <select value={value} onChange={(event) => set(id, event.target.value)}>
              <option value=""></option>
              {options?.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          ) : (
            <input
              type={type}
              step="any"
              maxLength={1000}
              value={value}
              onChange={(event) => set(id, event.target.value)}
            />
          )}
          {help && <span className="quiet">{help}</span>}
        </label>
      ))}
    </div>
  );
}

/** What it was given so far, in words. */
function givenTo(
  making: Making,
  usual: Partial<Usual>,
  gateways?: GatewayView[],
  places?: Memories['places'],
  libraries?: LibraryView[],
  providers?: ProviderModels[],
) {
  const named = (ids: string[], all: { id: string; name: string }[] = []) =>
    all.filter(({ id }) => ids.includes(id)).map(({ name }) => name);
  const memories = [...named(making.memoryIds, places), making.newMemory?.trim()].filter(Boolean);
  const model = making.model ?? usual.model;
  const platform = providers?.find(({ pluginId }) => pluginId === model?.pluginId);
  const modelName =
    model?.model === 'auto'
      ? words.autoModel
      : (platform?.models.find(({ id }) => id === model?.model)?.name ?? model?.model);
  const shelves = (libraries ?? [])
    .filter(({ id }) => (making.libraryIds ?? usual.libraryIds)?.includes(id))
    .map(({ id, name }) => [name, making.libraryFolders?.[id]].filter(Boolean).join('/'));
  return {
    model: platform ? `${platform.name}, ${modelName}` : words.noPlatform,
    libraries: shelves.join(', ') || words.noLibraryGiven,
    tools: named(making.gatewayIds, gateways).join(', ') || words.noneOfTools,
    memories: memories.join(', ') || words.noMemoryAtAll,
  };
}

function TryIt(
  props: PartProps & { given: ReturnType<typeof givenTo>; model: AgentDraft['model'] | undefined },
) {
  const { making, change, given, model } = props;
  const [said, setSaid] = useState<{ from: 'person' | 'agent'; text: string }[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const { act, problem } = useAct();
  const send = () => {
    const messages = [...said, { from: 'person' as const, text }];
    void act(async () => {
      setBusy(true);
      setSaid(messages);
      setText('');
      try {
        const answer = await call<{ text: string }>('/api/agents/try', 'POST', {
          instructions: making.instructions,
          settings: making.settings.map(({ label, value = '' }) => ({ label, value })),
          model,
          // The first one that is sent has to be from the person.
          messages: messages.slice(-39),
        });
        setSaid([...messages, { from: 'agent', text: answer.text }]);
      } catch (error) {
        setSaid(said);
        setText(text);
        throw error;
      } finally {
        setBusy(false);
      }
    });
  };
  const filled = making.settings.filter(({ value }) => value?.trim());
  return (
    <div className="trial">
      <div className="card">
        <p className="quiet">{words.tryNote}</p>
        <div className="said" aria-live="polite">
          {said.map((one, at) => (
            <div key={at} className={one.from}>
              {one.from === 'agent' ? <Reply text={one.text} /> : one.text}
            </div>
          ))}
          {busy && <p className="quiet">{words.working}</p>}
        </div>
        <Problem text={problem} />
        <form
          className="say"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() && !busy) send();
          }}
        >
          <input
            aria-label={words.tryType}
            placeholder={words.tryType}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" disabled={busy || !text.trim() || !model}>
            {words.send}
          </button>
        </form>
        {said.length > 0 && !busy && (
          <button type="button" className="plain" onClick={() => setSaid([])}>
            {words.startOver}
          </button>
        )}
      </div>
      <aside className="card">
        <h2>{words.summary}</h2>
        <h3>
          <Face making={making} /> {making.name}
        </h3>
        <p className="quiet">{making.role}</p>
        <dl>
          <dt>{words.newAgentSteps.model}</dt>
          <dd>{given.model}</dd>
          <dt>{words.newAgentSteps.tools}</dt>
          <dd>{given.tools}</dd>
          <dt>{words.libraries}</dt>
          <dd>{given.libraries}</dd>
          <dt>{words.artefacts}</dt>
          <dd>{words.artefactAccess[making.artefacts ?? 'none']}</dd>
          <dt>{words.newAgentSteps.memory}</dt>
          <dd>{given.memories}</dd>
          {making.settings.length > 0 && (
            <>
              <dt>{words.newAgentSteps.settings}</dt>
              <dd>
                {filled.length === 0
                  ? words.nothingFilled
                  : filled.map(({ label, value }) => `${label}: ${value}`).join('. ')}
              </dd>
            </>
          )}
        </dl>
        {making.schedule && (
          <label className="check">
            <input
              type="checkbox"
              checked={making.withSchedule}
              onChange={(event) => change({ withSchedule: event.target.checked })}
            />
            <span>
              {words.itsSchedule}
              <span className="about">{making.schedule.task}</span>
            </span>
          </label>
        )}
      </aside>
    </div>
  );
}

/** Making an agent, step by step. Once it has a name, it can be created at every step. */
export function NewAgent(props: {
  path: string[];
  mainId: string | undefined;
  reload(): Promise<void>;
}) {
  const { path, mainId, reload } = props;
  const [saved, setSaved] = useState(load);
  const making = saved ?? blank;
  const steps = stepsOf(making);
  // A step after the first needs something to work on.
  const step: Step = (saved && steps.find((one) => one === path[0])) || 'start';
  const at = steps.indexOf(step);
  const loaded = useLoaded<GatewayView[]>('/api/gateways');
  // Only Netro can change NetroBot itself.
  const gateways = loaded.value?.filter((one) => !isManaging(one));
  const libraries = useLoaded<LibraryView[]>('/api/libraries');
  const providers = useLoaded<ProviderModels[]>('/api/models');
  const usual = usualOf(providers.value ?? [], libraries.value ?? []);
  const model = making.model ?? usual.model;
  const servers = useLoaded<ToolServer[]>('/api/servers');
  const memories = useLoaded<Memories>('/api/memories');
  const [creating, setCreating] = useState(false);
  const { act, problem } = useAct();
  useEffect(() => {
    // Some browsers give a promise back, which is no way to clean up.
    void scrollTo(0, 0);
  }, [step]);

  const places = memories.value && [
    { id: 'own', name: words.ownMemory },
    ...memories.value.places.filter(({ id, kind }) => id !== mainId && kind !== 'project'),
  ];
  const given = givenTo(
    making,
    usual,
    gateways,
    places as Memories['places'] | undefined,
    libraries.value,
    providers.value,
  );
  const set = (next: Making) => {
    keep(next);
    setSaved(next);
  };
  const part = { making, change: (some: Partial<Making>) => set({ ...making, ...some }) };
  const create = () =>
    void act(async () => {
      setCreating(true);
      try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const draft = draftOf(making, zone, { libraryIds: [], ...usual, model: model! });
        const { id } = await call<Agent>('/api/agents', 'POST', draft);
        keep(undefined);
        await reload();
        location.hash = `#/chat/${id}`;
      } finally {
        setCreating(false);
      }
    });

  return (
    <section className="new-agent">
      <h1>{words.newAgent}</h1>
      <ol className="stages">
        {steps.map((one, index) => (
          <li key={one} className={index < at ? 'past' : undefined}>
            {saved || index === 0 ? (
              <a href={`#/new-agent/${one}`} aria-current={one === step ? 'step' : undefined}>
                {words.newAgentSteps[one]}
              </a>
            ) : (
              <span>{words.newAgentSteps[one]}</span>
            )}
          </li>
        ))}
      </ol>
      {step === 'start' && (
        <Start
          from={path[1]}
          making={saved}
          gateways={gateways}
          names={(id) => servers.value?.find((server) => server.id === id)?.name ?? id}
          use={(next) => {
            set(next);
            location.hash = '#/new-agent/who';
          }}
        />
      )}
      {step === 'who' && <Who {...part} />}
      {step === 'model' && <Ai {...part} providers={providers.value} usual={usual} />}
      {step === 'tools' && (
        <Uses
          {...part}
          gateways={gateways}
          libraries={libraries.value}
          usual={usual}
          failed={path[1] === 'not-connected'}
        />
      )}
      {step === 'memory' && (
        <Remembers {...part} places={places as Memories['places'] | undefined} />
      )}
      {step === 'settings' && <FillIn {...part} />}
      {step === 'try' && <TryIt {...part} given={given} model={model} />}
      <Problem
        text={
          problem ?? loaded.problem ?? libraries.problem ?? providers.problem ?? memories.problem
        }
      />
      {step !== 'start' && (
        <div className="foot">
          <a className="button" href={`#/new-agent/${steps[at - 1]}`}>
            {words.stepBack}
          </a>
          {making.name.trim() !== '' && (
            <span className="quiet">
              <Icon name="gateways" /> {given.tools}
            </span>
          )}
          <button
            type="button"
            className={step === 'try' ? 'primary' : undefined}
            disabled={creating || making.name.trim() === '' || !model || !libraries.value}
            onClick={create}
          >
            {creating ? words.creating : words.createAgent}
          </button>
          {steps[at + 1] && (
            <a className="button primary" href={`#/new-agent/${steps[at + 1]}`}>
              {words.stepNext}
            </a>
          )}
        </div>
      )}
    </section>
  );
}
