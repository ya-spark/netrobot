import type { PendingChange } from '@netrobot/api';
import { useState } from 'react';
import { call } from './api.js';
import { Box } from './Box.js';
import { words } from './words.js';

/** A change the main assistant asked for. It happens only when its button is pressed. */
export function ChangeBox(props: {
  change: PendingChange;
  answered(done: boolean): Promise<void>;
}) {
  const { id, title, parts, shown } = props.change;
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function answer(yes: boolean) {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`/api/changes/${encodeURIComponent(id)}`, 'POST', { yes, shown });
      await props.answered(yes);
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <Box
      lead={words.changeAsked}
      title={title}
      parts={parts}
      problem={problem}
      actions={
        <>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void answer(true)}
          >
            {id.startsWith('workflow:') ? words.goOn : words.confirmChange}
          </button>
          <button type="button" disabled={busy} onClick={() => void answer(false)}>
            {words.refuseChange}
          </button>
        </>
      }
    />
  );
}
