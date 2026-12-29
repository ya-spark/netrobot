import type { PluginPreview, PluginShelf, PluginSwitch } from '@netro-runtime/contracts';
import { useState } from 'react';
import { call, useLoaded } from './api.js';
import { words } from './words.js';

async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/** Adding a plugin, bringing one back, and going back to an earlier one. */
export function Library({ reload }: { reload(): Promise<void> }) {
  const shelf = useLoaded<PluginShelf>('/api/library');
  const [link, setLink] = useState('');
  const [read, setRead] = useState<PluginPreview>();
  const [change, setChange] = useState<PluginSwitch & { id: string }>();
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string>();
  const [packAdded, setPackAdded] = useState(false);

  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
      await Promise.all([shelf.reload(), reload()]);
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  const show = async (from: object) => {
    setRead(undefined);
    setRead(await call<PluginPreview>('/api/library/read', 'POST', from));
  };

  return (
    <div className="card">
      <p className="quiet">{words.pluginWarning}</p>
      <label>
        {words.pluginFile}
        <input
          type="file"
          accept=".zip"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void work(async () => show({ file: await base64(file) }));
          }}
        />
      </label>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void work(() => show({ link }));
        }}
      >
        <label>
          {words.skillLink}
          <input type="url" required value={link} onChange={(e) => setLink(e.target.value)} />
        </label>
        <button type="submit">{words.readIt}</button>
      </form>
      {read && (
        <>
          <h3>
            {read.name} {read.version}
          </h3>
          <p>{read.description}</p>
          <p className="quiet">{words.writtenBy(read.author)}</p>
          <p>{words.pluginType(read.type)}</p>
          <pre>{JSON.stringify(read.access, null, 2)}</pre>
          {read.updates && <p>{words.willUpdate(read.updates)}</p>}
          {read.replaces && <p className="notice">{words.willReplace(read.replaces)}</p>}
          {read.left.map((reason) => (
            <p key={reason} className="notice">
              {words.cannotMove} {reason}
            </p>
          ))}
          {read.needsPassword && (
            <label>
              {words.password}
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          <button
            type="button"
            className="primary"
            onClick={() =>
              void work(async () => {
                await call('/api/library', 'POST', {
                  token: read.token,
                  ...(read.needsPassword && { password }),
                });
                setRead(undefined);
                setPackAdded(read.type === 'tools' && !read.updates);
                setPassword('');
              })
            }
          >
            {read.updates ? words.updateIt : words.add}
          </button>
        </>
      )}
      {packAdded && (
        <p role="status">
          {words.packAdded} <a href="#/gateways">{words.openGateways}</a>
        </p>
      )}
      {shelf.value?.back.map(({ slot, name }) => (
        <p key={slot}>
          <button
            type="button"
            onClick={() => {
              const guarded = slot === 'accounts' || slot === 'safety';
              const typed = guarded ? prompt(words.password) : undefined;
              if (typed === null) return;
              void work(() =>
                call(`/api/library/${slot}/go-back`, 'POST', typed ? { password: typed } : {}),
              );
            }}
          >
            {words.goBackTo(name)}
          </button>
        </p>
      ))}
      {shelf.value?.others.map(({ id, name }) => (
        <p key={id}>
          <button
            type="button"
            onClick={() =>
              void work(async () => {
                setChange(undefined);
                setChange({ ...(await call<PluginSwitch>(`/api/library/${id}/use`)), id });
              })
            }
          >
            {words.useInstead(name)}
          </button>
        </p>
      ))}
      {change && (
        <div className="notice">
          <p>{words.willReplace(change.replaces)}</p>
          {change.left.map((reason) => (
            <p key={reason}>
              {words.cannotMove} {reason}
            </p>
          ))}
          {change.jobs.length > 0 && (
            <>
              <p>{words.unfinishedJobs}</p>
              <ul>
                {change.jobs.map((job, at) => (
                  <li key={at}>{job}</li>
                ))}
              </ul>
            </>
          )}
          {change.needsPassword && (
            <label>
              {words.password}
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          <button
            type="button"
            onClick={() =>
              void work(async () => {
                await call(`/api/library/${change.id}/use`, 'POST', {
                  stopJobs: change.jobs.length > 0,
                  ...(change.needsPassword && { password }),
                });
                setChange(undefined);
                setPassword('');
              })
            }
          >
            {change.jobs.length > 0 ? words.cancelAndSwitch : words.useInstead(change.name)}
          </button>{' '}
          <button type="button" onClick={() => setChange(undefined)}>
            {change.jobs.length > 0 ? words.letThemFinish : words.notNow}
          </button>
        </div>
      )}
      {shelf.value?.removed.map(({ id, name }) => (
        <p key={id}>
          <button
            type="button"
            onClick={() => void work(() => call(`/api/library/${id}/back-again`, 'POST'))}
          >
            {words.bringBack(name)}
          </button>
        </p>
      ))}
      {problem && <p className="notice">{problem}</p>}
    </div>
  );
}

export function RemovePlugin({
  id,
  name,
  reload,
}: {
  id: string;
  name: string;
  reload(): Promise<void>;
}) {
  const [problem, setProblem] = useState<string>();
  return (
    <>
      <button
        type="button"
        className="danger"
        onClick={() => {
          if (!confirm(words.confirmRemove(name))) return;
          const data = confirm(words.alsoData(name));
          void call(`/api/library/${id}?data=${data}`, 'DELETE')
            .then(reload)
            .catch((error: Error) => setProblem(error.message));
        }}
      >
        {words.forget}
      </button>
      {problem && <p className="notice">{problem}</p>}
    </>
  );
}
