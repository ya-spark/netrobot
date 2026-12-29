import type { Agent, Asked, Json, Waiting } from '@netro-runtime/contracts';
import type { PendingChange } from '@netrobot/api';
import { useState } from 'react';
import { call } from './api.js';
import { Box, Boxes } from './Box.js';
import { AskedBox } from './Asked.js';
import { ChangeBox } from './Changes.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

/** Everything the action would do, one entry for each part. Nothing is left out. */
function partsOf(details: Json): [label: string, value: Json][] {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) {
    return [[words.details, details]];
  }
  return Object.entries(details);
}
const toText = (value: Json) =>
  typeof value === 'string' ? value : JSON.stringify(value, null, 2);

function ApprovalBox(props: { item: Waiting; who: string; answered(): Promise<void> }) {
  const { approvalId, action, names = [], suggested } = props.item;
  const parts = partsOf(action.details);
  const [choice, setChoice] = useState(0);
  /** What the person typed for each part, once they chose to edit. */
  const [edited, setEdited] = useState<string[]>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  /** The details again, with what was typed. Text stays text, and anything else is read back. */
  function changed(typed: string[]): Json {
    const values = parts.map(([, value], at) => {
      const text = typed[at] ?? '';
      if (text === toText(value)) return value;
      return typeof value === 'string' ? text : (JSON.parse(text) as Json);
    });
    if (parts.length === 1 && parts[0]![1] === action.details) return values[0]!;
    return Object.fromEntries(parts.map(([label], at) => [label, values[at]!]));
  }

  async function answer(value: 'allow' | 'deny', always: boolean) {
    setBusy(true);
    setProblem(undefined);
    try {
      const chosen = suggested[choice];
      await call(`/api/approvals/${approvalId}`, 'POST', {
        answer: value,
        ...(always &&
          chosen && {
            keep: { agentId: chosen.agentId, action: chosen.action, only: chosen.only },
          }),
        ...(value === 'allow' && edited && { edited: changed(edited) }),
      });
      await props.answered();
    } catch (error) {
      setProblem(error instanceof SyntaxError ? words.badEdit : (error as Error).message);
      setBusy(false);
    }
  }

  return (
    <Box
      lead={words.wants(props.who)}
      title={action.summary}
      problem={problem}
      parts={[
        // A changed id would be of something else.
        ...(edited
          ? []
          : names.map(({ kind, name }) => ({ label: words.nameOf(kind), text: name }))),
        ...parts.map(([label, value], at) => ({
          label,
          text: edited ? (
            <textarea
              aria-label={label}
              rows={1}
              value={edited[at]}
              onChange={(event) =>
                setEdited(edited.map((text, other) => (other === at ? event.target.value : text)))
              }
            />
          ) : (
            toText(value)
          ),
        })),
      ]}
      actions={
        <>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void answer('allow', false)}
          >
            {words.allow}
          </button>
          <button type="button" disabled={busy} onClick={() => void answer('deny', false)}>
            {words.deny}
          </button>
          {!edited && (
            <button
              type="button"
              className="plain"
              onClick={() => setEdited(parts.map(([, value]) => toText(value)))}
            >
              {words.editFirst}
            </button>
          )}
        </>
      }
    >
      {suggested.length > 0 ? (
        <details className="always">
          <summary>{words.always}</summary>
          {suggested.map((rule, index) => (
            <label key={rule.text} className="check">
              <input type="radio" checked={index === choice} onChange={() => setChoice(index)} />
              {rule.text}
            </label>
          ))}
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void answer('allow', true)}>
              {words.allowAlways}
            </button>
            <button type="button" disabled={busy} onClick={() => void answer('deny', true)}>
              {words.denyAlways}
            </button>
          </div>
        </details>
      ) : (
        <p className="quiet">{words.everyTime}</p>
      )}
    </Box>
  );
}

export interface QuestionsProps {
  waiting: Waiting[];
  changes: PendingChange[];
  /** What services ask in the middle of a call. */
  asked: Asked[];
  agents: Agent[];
  /** Called when one was answered, to look again at what is left. */
  answered(): Promise<void>;
}

/** Everything that waits for the person's answer: actions of agents, and changes to NetroBot. */
export function Questions({ waiting, changes, asked, agents, answered }: QuestionsProps) {
  // What was just agreed to stays in sight, so that pressing the button has an answer.
  const [made, setMade] = useState<string[]>([]);
  if (waiting.length + changes.length + asked.length + made.length === 0) return null;
  return (
    <Boxes>
      {made.map((title, at) => (
        <p key={at} className="made" role="status">
          <Icon name="approvals" /> {words.made(title)}
        </p>
      ))}
      {asked.map((item) => (
        <AskedBox key={item.id} asked={item} answered={answered} />
      ))}
      {changes.map((change) => (
        <ChangeBox
          key={change.id}
          change={change}
          answered={(done) => {
            if (done) setMade((before) => [...before, change.title]);
            return answered();
          }}
        />
      ))}
      {waiting.map((item) => (
        <ApprovalBox
          key={item.approvalId}
          item={item}
          who={agents.find(({ id }) => id === item.agentId)?.name ?? words.name}
          answered={answered}
        />
      ))}
    </Boxes>
  );
}

export const Approvals = (props: QuestionsProps) => (
  <section>
    <h1>{words.approvals}</h1>
    <p className="quiet">{words.approvalsNote}</p>
    {props.waiting.length + props.changes.length + props.asked.length === 0 && (
      <p className="empty">
        <Icon name="approvals" /> {words.nothingWaiting}
      </p>
    )}
    <Questions {...props} />
  </section>
);
