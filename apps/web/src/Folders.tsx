import type { AgentFolder } from '@netro-runtime/contracts';
import { useState } from 'react';
import { call, useLoaded } from './api.js';
import { Icon } from './Icon.js';
import { ChooseFolder, useWork } from './Libraries.js';
import { words } from './words.js';

type Choice = Omit<AgentFolder, 'id' | 'agentId'>;

/** The folders on this computer that an agent may work in. Each choice counts at once. */
export function Folders({ agentId }: { agentId: string }) {
  const address = `/api/agents/${agentId}/folders`;
  const { value, problem, reload } = useLoaded<AgentFolder[]>(address);
  const [choosing, setChoosing] = useState(false);
  const { work, busy, shown } = useWork(reload);
  const save = ({ path, access, commands, trusted }: Choice) =>
    work(() => call(address, 'PUT', { path, access, commands, trusted }));

  return (
    <fieldset disabled={busy}>
      <legend>
        {words.workFolders} {value && <span className="badge">{value.length}</span>}
      </legend>
      <p className="quiet">{words.workFoldersAbout}</p>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {value?.map((folder) => (
        <div key={folder.id} className="work-folder" role="group" aria-label={folder.path}>
          <p>{folder.path}</p>
          <label>
            {words.folderAccess}
            <select
              value={folder.access}
              onChange={(event) =>
                void save({ ...folder, access: event.target.value as AgentFolder['access'] })
              }
            >
              {Object.entries(words.folderAccesses).map(([access, label]) => (
                <option key={access} value={access}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={folder.trusted}
              onChange={(event) => void save({ ...folder, trusted: event.target.checked })}
            />
            <span>
              {words.folderTrusted}
              <span className="about">{words.folderTrustedAbout}</span>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={folder.commands}
              onChange={(event) => {
                const commands = event.target.checked;
                if (commands && !confirm(words.confirmCommands)) return;
                void save({ ...folder, commands });
              }}
            />
            <span>
              {words.folderCommands}
              <span className="about">{words.folderCommandsAbout}</span>
            </span>
          </label>
          <button
            type="button"
            aria-label={words.remove(folder.path)}
            onClick={() => void work(() => call(`${address}/${folder.id}`, 'DELETE'))}
          >
            {words.takeOut}
          </button>
        </div>
      ))}
      {choosing ? (
        <ChooseFolder
          close={() => setChoosing(false)}
          choose={async (path) => {
            // The careful choice. The person can allow more afterwards.
            if (await save({ path, access: 'ask', commands: false, trusted: false })) {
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
    </fieldset>
  );
}
