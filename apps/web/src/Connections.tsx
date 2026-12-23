import type { Gateway, ToolServer } from '@netrobot/contracts';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { words } from './words.js';

/** Splits a command as a terminal does, so that a part in quotes stays whole. */
const parts = (text: string) =>
  (text.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((part) => part.replace(/^(["'])(.*)\1$/, '$2'));

/** One "NAME=value" on each line. */
const keysIn = (text: string) =>
  Object.fromEntries(
    text
      .split('\n')
      .map((line) => /^\s*([^=\s]+)\s*=(.*)$/.exec(line))
      .filter((found) => found !== null)
      .map((found) => [found[1]!, found[2]!.trim()]),
  );

function useWork() {
  const [problem, setProblem] = useState<string>();
  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  return { work, problem };
}

function GatewayForm(props: { gateway?: Gateway; servers: ToolServer[]; reload(): Promise<void> }) {
  const { gateway, servers, reload } = props;
  const [name, setName] = useState(gateway?.name ?? '');
  const [chosen, setChosen] = useState<string[]>(gateway?.tools.map((tool) => tool.pluginId) ?? []);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const { work, problem } = useWork();

  function save(event: FormEvent) {
    event.preventDefault();
    void work(async () => {
      await call('/api/gateways', 'PUT', {
        ...(gateway && { id: gateway.id }),
        name,
        tools: chosen.map((pluginId) => ({
          pluginId,
          ...gateway?.tools.find((tool) => tool.pluginId === pluginId),
          keys: keysIn(keys[pluginId] ?? ''),
        })),
      });
      setKeys({});
      if (!gateway) {
        setName('');
        setChosen([]);
      }
      await reload();
    });
  }

  return (
    <Fold
      title={gateway?.name ?? words.newGateway}
      about={gateway?.tools
        .map(({ pluginId }) => servers.find(({ id }) => id === pluginId)?.name ?? pluginId)
        .join(', ')}
    >
      <form onSubmit={save}>
        <label>
          {words.gatewayName}
          <input required value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        {servers.map((server) => (
          <div key={server.id}>
            <label className="check">
              <input
                type="checkbox"
                checked={chosen.includes(server.id)}
                onChange={(event) =>
                  setChosen(
                    event.target.checked
                      ? [...chosen, server.id]
                      : chosen.filter((id) => id !== server.id),
                  )
                }
              />
              {server.name}
            </label>
            {chosen.includes(server.id) && (
              <label>
                {gateway?.tools.find((tool) => tool.pluginId === server.id)?.signInId
                  ? words.newKeys
                  : words.keys}
                <textarea
                  rows={2}
                  autoComplete="off"
                  value={keys[server.id] ?? ''}
                  onChange={(event) => setKeys({ ...keys, [server.id]: event.target.value })}
                />
              </label>
            )}
          </div>
        ))}
        <button type="submit">{gateway ? words.save : words.create}</button>
        {gateway && (
          <button
            type="button"
            className="danger"
            onClick={() =>
              void work(async () => {
                await call(`/api/gateways/${gateway.id}`, 'DELETE');
                await reload();
              })
            }
          >
            {words.forget}
          </button>
        )}
        {problem && <p className="notice">{problem}</p>}
      </form>
    </Fold>
  );
}

function KeyAccount({ server, reload }: { server: ToolServer; reload(): Promise<void> }) {
  const [key, setKey] = useState('');
  const { work, problem } = useWork();
  const { connected, setupUrl } = server.signIn!;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void work(async () => {
          await call(`/api/servers/${server.id}/account-key`, 'PUT', { key });
          setKey('');
          await reload();
        });
      }}
    >
      {setupUrl && (
        <p>
          <a href={setupUrl} target="_blank" rel="noreferrer">
            {words.freeKey}
          </a>
        </p>
      )}
      <label>
        {connected ? words.newKey : words.accountKey}
        <input
          type="password"
          autoComplete="off"
          required
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      <button type="submit">{words.save}</button>
      {problem && <p className="notice">{problem}</p>}
    </form>
  );
}

/** The one-time steps to make a key with Google. Once there is one, `use` goes on by itself. */
function MakeKey(props: { name: string; setupUrl?: string; use(file: string): void }) {
  const { name, setupUrl, use } = props;
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  return (
    <>
      <p className="quiet">{words.whyKey}</p>
      <ol>
        <li>
          <a href={setupUrl} target="_blank" rel="noreferrer">
            {words.keyStepOpen}
          </a>{' '}
          {words.keyStepOpenNote}
        </li>
        <li>{words.keyStepSave}</li>
        <li>{words.keyStepChoose}</li>
      </ol>
      <label>
        {words.keyFile}
        <input
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const input = event.target;
            void input.files?.[0]?.text().then((file) => {
              // So that choosing the same file again counts.
              input.value = '';
              use(file);
            });
          }}
        />
      </label>
      <details>
        <summary>{words.pasteInstead}</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const installed = { client_id: id.trim(), client_secret: secret.trim() };
            use(JSON.stringify({ installed }));
          }}
        >
          <label>
            {words.clientId}
            <input
              required
              autoComplete="off"
              value={id}
              onChange={(event) => setId(event.target.value)}
            />
          </label>
          <label>
            {words.clientSecret}
            <input
              type="password"
              required
              autoComplete="off"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </label>
          <button type="submit">{words.connect(name)}</button>
        </form>
      </details>
    </>
  );
}

function Account({ server, reload }: { server: ToolServer; reload(): Promise<void> }) {
  const { work, problem } = useWork();
  const [making, setMaking] = useState(false);
  const [opening, setOpening] = useState(false);
  const { hasKey, connected, setupUrl } = server.signIn!;
  const path = `/api/servers/${server.id}`;
  // The server puts how a sign-in ended at the end of the address.
  const ended = words.signInProblems[location.hash.split('/')[2] ?? ''];

  const signIn = (file?: string) =>
    void work(async () => {
      setOpening(true);
      try {
        if (file !== undefined) await call(`${path}/key`, 'PUT', { file });
        const { url } = await call<{ url: string }>(`${path}/sign-in`, 'POST');
        location.assign(url);
      } catch (error) {
        setOpening(false);
        throw error;
      }
    });

  return (
    <>
      {connected && <p>{words.connected}</p>}
      {!connected && !problem && ended && <p className="notice">{ended}</p>}
      <button
        type="button"
        className="primary"
        disabled={opening}
        onClick={() => (hasKey ? signIn() : setMaking(!making))}
      >
        {opening ? words.opening : connected ? words.signInAgain : words.connect(server.name)}
      </button>
      {connected && (
        <button
          type="button"
          className="danger"
          onClick={() =>
            void work(async () => {
              await call(`${path}/disconnect`, 'POST');
              await reload();
            })
          }
        >
          {words.disconnect}
        </button>
      )}
      {!hasKey && making && (
        <>
          <h4>{words.setUpOnce}</h4>
          <MakeKey name={server.name} {...(setupUrl && { setupUrl })} use={signIn} />
        </>
      )}
      {hasKey && !connected && (
        <details>
          <summary>{words.anotherKey}</summary>
          <MakeKey name={server.name} {...(setupUrl && { setupUrl })} use={signIn} />
        </details>
      )}
      {problem && <p className="notice">{problem}</p>}
    </>
  );
}

function AddServer({ reload }: { reload(): Promise<void> }) {
  const [name, setName] = useState('');
  const [where, setWhere] = useState('');
  const { work, problem } = useWork();

  function add(event: FormEvent) {
    event.preventDefault();
    void work(async () => {
      const [command, ...args] = parts(where);
      await call(
        '/api/servers',
        'POST',
        /^https?:\/\//.test(where) ? { name, url: where.trim() } : { name, command, args },
      );
      setName('');
      setWhere('');
      await reload();
    });
  }

  return (
    <Fold title={words.addServer}>
      <form onSubmit={add}>
        <p className="quiet">{words.serverWarning}</p>
        <label>
          {words.serverName}
          <input required value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          {words.serverWhere}
          <input required value={where} onChange={(event) => setWhere(event.target.value)} />
        </label>
        <button type="submit">{words.add}</button>
        {problem && <p className="notice">{problem}</p>}
      </form>
    </Fold>
  );
}

/** The apps and services agents can use. */
export function ToolServers({ cameBack }: { cameBack: boolean }) {
  const servers = useLoaded<ToolServer[]>('/api/servers');
  const { work, problem } = useWork();
  const { reload } = servers;
  return (
    <>
      <p className="quiet">{words.toolsNote}</p>
      {(servers.problem ?? problem) && <p className="notice">{servers.problem ?? problem}</p>}
      {servers.value?.map((server) => (
        <Fold
          key={server.id}
          title={
            <>
              {server.name}
              {server.signIn && (
                <span className={server.signIn.connected ? 'badge good' : 'badge'}>
                  {server.signIn.connected ? words.isConnected : words.notConnected}
                </span>
              )}
              {server.problem && <span className="badge bad">{words.state.failed}</span>}
            </>
          }
          about={server.description}
          // Someone back from a sign-in that did not work sees why.
          open={cameBack && server.signIn?.kind === 'oauth'}
        >
          {server.problem && <p className="notice">{server.problem}</p>}
          {server.signIn?.kind === 'oauth' && <Account server={server} reload={reload} />}
          {server.signIn?.kind === 'key' && <KeyAccount server={server} reload={reload} />}
          {!server.added && !server.signIn && server.tools.length > 0 && (
            <ul className="chips">
              {server.tools.map(({ name }) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          )}
          {server.added &&
            server.tools.map((tool) => (
              <label key={tool.name}>
                {tool.name}
                <select
                  value={tool.effect ?? ''}
                  onChange={(event) =>
                    void work(async () => {
                      await call(`/api/servers/${server.id}/effect`, 'PUT', {
                        tool: tool.name,
                        effect: event.target.value,
                      });
                      await servers.reload();
                    })
                  }
                >
                  {!tool.effect && <option value="">{words.notSaid}</option>}
                  {Object.entries(words.toolEffects).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          {server.added && (
            <button
              type="button"
              className="danger"
              onClick={() =>
                void work(async () => {
                  await call(`/api/servers/${server.id}`, 'DELETE');
                  await reload();
                })
              }
            >
              {words.forget}
            </button>
          )}
        </Fold>
      ))}
      <AddServer reload={reload} />
    </>
  );
}

/** Sets of tools, which are what an agent is given. */
export function Gateways() {
  const servers = useLoaded<ToolServer[]>('/api/servers');
  const gateways = useLoaded<Gateway[]>('/api/gateways');
  return (
    <>
      <p className="quiet">{words.gatewaysNote}</p>
      {gateways.problem && <p className="notice">{gateways.problem}</p>}
      {gateways.value?.map((gateway) => (
        <GatewayForm
          key={gateway.id}
          gateway={gateway}
          servers={servers.value ?? []}
          reload={gateways.reload}
        />
      ))}
      <GatewayForm servers={servers.value ?? []} reload={gateways.reload} />
    </>
  );
}
