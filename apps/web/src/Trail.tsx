import type { Trail as TrailInfo, TrailStep } from '@netro-runtime/contracts';
import { useEffect, useState } from 'react';
import { Icon } from './Icon.js';
import { Reply } from './Reply.js';
import { words } from './words.js';

type ToolStep = Extract<TrailStep, { type: 'tool' }>;

/** A step in plain words, such as "Searched the web". */
function saying({ action, state }: ToolStep): string {
  // A gateway puts the names of the plugin and itself in front.
  const name = action.split('.').at(-1)!;
  const known = words.steps[name];
  if (known) return state === 'doing' ? known[0] : known[1];
  const plain = name.replace(/[_-]+/g, ' ');
  return state === 'doing' ? words.using(plain) : words.used(plain);
}

const looks = { doing: 'dots', done: 'tick', failed: 'close' } as const;

function Tool({ step }: { step: ToolStep }) {
  return (
    <li className={`tool ${step.state}`}>
      <Icon name={looks[step.state]} />
      <span>
        {saying(step)}
        {step.state === 'failed' && ` (${words.didNotWork})`}
        {step.about && <span className="about">{step.about}</span>}
        {step.problem && <span className="about">{step.problem}</span>}
      </span>
    </li>
  );
}

/** The time, every second for as long as something is under way. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/** Each step, with what the model shared of its thinking. */
export const Steps = ({ trail }: { trail: TrailInfo }) => (
  <ol>
    {trail.steps.map((step, at) =>
      step.type === 'tool' ? (
        <Tool key={at} step={step} />
      ) : (
        <li key={at} className={step.type}>
          <Reply text={step.text} />
        </li>
      ),
    )}
  </ol>
);

/**
 * How an answer came about: one line that opens to show what the model shared of its thinking.
 * While the agent works, the tools it uses are in sight under it.
 */
export function Trail(props: {
  trail: TrailInfo;
  /** Set while the agent works: since when its time goes on. */
  since?: number | undefined;
}) {
  const { trail, since } = props;
  const running = since !== undefined;
  const [open, setOpen] = useState(false);
  const now = useNow(running);
  const seconds = Math.round((trail.ms + (running ? Math.max(0, now - since) : 0)) / 1000);
  const { steps } = trail;
  const tools = steps.filter((step) => step.type === 'tool');
  if (!running && steps.length === 0) return null;
  const line = (
    <>
      <span className={running ? 'working' : ''}>
        {running ? words.thinking(seconds) : words.thought(seconds)}
      </span>
      {!running && tools.length > 0 && (
        <span className="count-of">{words.stepCount(tools.length)}</span>
      )}
    </>
  );
  return (
    <div className="trail">
      {steps.length === 0 ? (
        <p className="line">{line}</p>
      ) : (
        <button
          type="button"
          className="plain line"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {line}
          <Icon name={open ? 'up' : 'down'} />
        </button>
      )}
      {open ? (
        <Steps trail={trail} />
      ) : (
        running &&
        tools.length > 0 && (
          <ol>
            {tools.map((step) => (
              <Tool key={step.id} step={step} />
            ))}
          </ol>
        )
      )}
    </div>
  );
}
