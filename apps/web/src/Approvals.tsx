import type { Agent, Waiting } from '@netrobot/contracts';
import { useState } from 'react';
import { call } from './api.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

/** Everything the action would do, one line for each part. Nothing is left out. */
function Details({ value }: { value: unknown }) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return <pre>{JSON.stringify(value, null, 2)}</pre>;
  }
  return (
    <dl>
      {Object.entries(value).map(([name, part]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{typeof part === 'string' ? part : JSON.stringify(part, null, 2)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Card({ item, who }: { item: Waiting; who: string }) {
  const { approvalId, action, suggested } = item;
  const [choice, setChoice] = useState(0);
  const [edited, setEdited] = useState<string>();
  const [problem, setProblem] = useState<string>();

  async function answer(value: 'allow' | 'deny', always: boolean) {
    setProblem(undefined);
    try {
      const chosen = suggested[choice];
      const changed =
        value === 'allow' && edited !== undefined ? (JSON.parse(edited) as unknown) : undefined;
      await call(`/api/approvals/${approvalId}`, 'POST', {
        answer: value,
        ...(always &&
          chosen && {
            keep: { agentId: chosen.agentId, action: chosen.action, only: chosen.only },
          }),
        ...(changed !== undefined && { edited: changed }),
      });
    } catch (error) {
      setProblem(error instanceof SyntaxError ? words.badEdit : (error as Error).message);
    }
  }

  return (
    <article className="card">
      <p className="quiet">{words.wants(who)}</p>
      <h2>{action.summary}</h2>
      {edited === undefined ? (
        <Details value={action.details} />
      ) : (
        <textarea
          rows={8}
          aria-label={words.editFirst}
          value={edited}
          onChange={(event) => setEdited(event.target.value)}
        />
      )}
      <p>
        <button type="button" className="primary" onClick={() => void answer('allow', false)}>
          {words.allow}
        </button>
        <button type="button" onClick={() => void answer('deny', false)}>
          {words.deny}
        </button>
        {edited === undefined && (
          <button type="button" onClick={() => setEdited(JSON.stringify(action.details, null, 2))}>
            {words.editFirst}
          </button>
        )}
      </p>
      {suggested.length > 0 ? (
        <fieldset>
          <legend>{words.always}</legend>
          {suggested.map((rule, index) => (
            <label key={rule.text} className="check">
              <input type="radio" checked={index === choice} onChange={() => setChoice(index)} />
              {rule.text}
            </label>
          ))}
          <button type="button" onClick={() => void answer('allow', true)}>
            {words.allowAlways}
          </button>
          <button type="button" onClick={() => void answer('deny', true)}>
            {words.denyAlways}
          </button>
        </fieldset>
      ) : (
        <p className="quiet">{words.everyTime}</p>
      )}
      {problem && <p className="notice">{problem}</p>}
    </article>
  );
}

export function Approvals({ waiting, agents }: { waiting: Waiting[]; agents: Agent[] }) {
  return (
    <section>
      <h1>{words.approvals}</h1>
      <p className="quiet">{words.approvalsNote}</p>
      {waiting.length === 0 && (
        <p className="empty">
          <Icon name="approvals" /> {words.nothingWaiting}
        </p>
      )}
      {waiting.map((item) => (
        <Card
          key={item.approvalId}
          item={item}
          who={agents.find(({ id }) => id === item.agentId)?.name ?? words.name}
        />
      ))}
    </section>
  );
}
