import type { Gateway } from '@netrobot/contracts';
import type { AgentPack } from '@netrobot/contracts/api';
import { useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { words } from './words.js';

async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/** An agent from someone else, read in full before it is added. */
export function ImportAgent({ reload }: { reload(): Promise<void> }) {
  const gateways = useLoaded<Gateway[]>('/api/gateways');
  const [link, setLink] = useState('');
  const [pack, setPack] = useState<AgentPack>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [problem, setProblem] = useState<string>();

  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  const show = async (from: object) => {
    setPack(undefined);
    setChosen([]);
    setPack(await call<AgentPack>('/api/packs/read', 'POST', from));
  };

  return (
    <Fold title={words.addAgentPack}>
      <label>
        {words.agentFile}
        <input
          type="file"
          accept=".md,.zip"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void work(async () => show({ name: file.name, file: await base64(file) }));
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
      {pack && (
        <>
          <h3>{pack.name}</h3>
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
          {pack.tools.length > 0 && <p>{words.asksFor(pack.tools.map(({ name }) => name))}</p>}
          {pack.schedule && <p className="quiet">{words.scheduleOff(pack.schedule.task)}</p>}
          {(gateways.value?.length ?? 0) > 0 && (
            <fieldset>
              <legend>{words.giveGateways}</legend>
              {gateways.value!.map(({ id, name }) => (
                <label key={id} className="check">
                  <input
                    type="checkbox"
                    checked={chosen.includes(id)}
                    onChange={(event) =>
                      setChosen(
                        event.target.checked
                          ? [...chosen, id]
                          : chosen.filter((item) => item !== id),
                      )
                    }
                  />
                  {name}
                </label>
              ))}
            </fieldset>
          )}
          <button
            type="button"
            className="primary"
            onClick={() =>
              void work(async () => {
                const { id } = await call<{ id: string }>('/api/packs', 'POST', {
                  pack,
                  gatewayIds: chosen,
                  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                });
                await reload();
                setPack(undefined);
                location.hash = `#/chat/${id}`;
              })
            }
          >
            {words.add}
          </button>
        </>
      )}
      {problem && <p className="notice">{problem}</p>}
    </Fold>
  );
}

/** Shows everything in an agent's package before it is saved to a file. */
export function ShareAgent({ agentId }: { agentId: string }) {
  const [saved, setSaved] = useState<{
    name: string;
    zip: string;
    files: { path: string; text: string }[];
  }>();
  const [problem, setProblem] = useState<string>();
  return (
    <div className="card">
      <button
        type="button"
        onClick={() =>
          void call<NonNullable<typeof saved>>(`/api/agents/${agentId}/pack`)
            .then(setSaved)
            .catch((error: Error) => setProblem(error.message))
        }
      >
        {words.share}
      </button>
      {saved && (
        <>
          <p className="quiet">{words.shareNote}</p>
          {saved.files.map((file) => (
            <details key={file.path} open={file.path === 'AGENT.md'}>
              <summary>{file.path}</summary>
              <pre>{file.text}</pre>
            </details>
          ))}
          <a
            className="button"
            href={`data:application/zip;base64,${saved.zip}`}
            download={saved.name}
          >
            {words.download}
          </a>
        </>
      )}
      {problem && <p className="notice">{problem}</p>}
    </div>
  );
}
