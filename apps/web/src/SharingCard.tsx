import type { Sharing } from '@netrobot/contracts/api';
import { useState } from 'react';
import { call, useLoaded } from './api.js';
import { words } from './words.js';

/** Lets a phone on the same network open NetroBot. Off at first. */
export function SharingCard() {
  const sharing = useLoaded<Sharing>('/api/sharing');
  const [problem, setProblem] = useState<string>();
  if (!sharing.value) return null;
  const { on, links } = sharing.value;
  return (
    <div className="card">
      <h2>{words.otherDevices}</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(event) => {
            setProblem(undefined);
            void call('/api/sharing', 'PUT', { on: event.target.checked })
              .catch((error: Error) => setProblem(error.message))
              .then(sharing.reload);
          }}
        />
        {words.shareHome}
      </label>
      {on && (
        <>
          <p className="quiet">{words.shareWarning}</p>
          {links.map((link) => (
            <p key={link}>
              <code>{link}</code>
            </p>
          ))}
        </>
      )}
      {problem && <p className="notice">{problem}</p>}
    </div>
  );
}
