import type { PendingChange } from '@netrobot/contracts';
import { useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { words } from './words.js';

/** Changes the main assistant asked for. Each happens only when its button is pressed. */
export function Changes() {
  const changes = useLoaded<PendingChange[]>('/api/changes');
  const { reload } = changes;
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    const again = setInterval(() => void reload(), 3000);
    return () => clearInterval(again);
  }, [reload]);
  const answer = ({ id, shown }: PendingChange, yes: boolean) => {
    setProblem(undefined);
    void call(`/api/changes/${id}`, 'POST', { yes, shown })
      .catch((error: Error) => setProblem(error.message))
      .then(reload);
  };
  return (
    <>
      {changes.value?.map((change) => (
        <article key={change.id} className="card ask">
          <p>{words.changeAsked}</p>
          <pre>{change.shown}</pre>
          <p>
            <button type="button" className="primary" onClick={() => answer(change, true)}>
              {words.confirmChange}
            </button>{' '}
            <button type="button" onClick={() => answer(change, false)}>
              {words.refuseChange}
            </button>
          </p>
        </article>
      ))}
      {problem && <p className="notice">{problem}</p>}
    </>
  );
}
