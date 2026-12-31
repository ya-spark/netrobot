import { useState } from 'react';
import { call } from './api.js';
import { words } from './words.js';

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
