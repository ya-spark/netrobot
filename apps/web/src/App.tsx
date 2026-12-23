import type { ServerStatus } from '@netrobot/contracts';
import { useEffect, useState } from 'react';

export function App() {
  const [status, setStatus] = useState<ServerStatus | 'failed'>();

  useEffect(() => {
    const request = new AbortController();
    fetch('/api/status', { signal: request.signal })
      .then((response) => {
        if (!response.ok) throw new Error(response.statusText);
        return response.json() as Promise<ServerStatus>;
      })
      .then(setStatus)
      .catch(() => {
        if (!request.signal.aborted) setStatus('failed');
      });
    return () => request.abort();
  }, []);

  return (
    <main>
      <h1>NetroBot</h1>
      <p role="status">
        {status === undefined
          ? 'Connecting…'
          : status === 'failed'
            ? 'Cannot reach the server. Check that it is still running.'
            : `Running, version ${status.version}`}
      </p>
    </main>
  );
}
