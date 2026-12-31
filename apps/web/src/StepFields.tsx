import type { Agent, Json } from '@netro-runtime/contracts';
import type { WorkflowTest } from '@netrobot/api';
import { useLoaded } from './api.js';
import { after, end, fresh, type Kind, reaches, type Side, sidesOf, type Step } from './flow.js';
import { words } from './words.js';
import { plain, saying } from './Workflows.js';

interface Tool {
  name: string;
  description: string;
  input: { properties?: { [name: string]: Field }; required?: string[] };
}
interface Field {
  type?: string | string[];
  description?: string;
}

const isText = ({ type }: Field) => type === undefined || type === 'string';

/** What a tool is given. Text is typed as it is, and anything else as it is written in JSON. */
function ToolInput(props: {
  tool: Tool;
  input: { [name: string]: Json };
  change(input: { [name: string]: Json }): void;
}) {
  const { tool, input, change } = props;
  const set = (name: string, field: Field, typed: string) => {
    const { [name]: _, ...others } = input;
    if (typed === '') return change(others);
    let value: Json = typed;
    if (!isText(field)) {
      try {
        value = JSON.parse(typed) as Json;
      } catch {
        // Kept as typed. The tool says what is wrong with it.
      }
    }
    change({ ...others, [name]: value });
  };
  return Object.entries(tool.input.properties ?? {}).map(([name, field]) => {
    const value = input[name];
    return (
      <label key={name}>
        {plain(name)}
        {tool.input.required?.includes(name) ? '' : ` (${words.optional})`}
        <textarea
          rows={1}
          defaultValue={
            value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value)
          }
          onChange={(event) => set(name, field, event.target.value)}
        />
        {field.description && <span className="quiet">{field.description}</span>}
      </label>
    );
  });
}

/** A text that can hold what earlier steps gave. */
function Words(props: {
  label: string;
  text: string;
  steps: Step[];
  number: number;
  rows?: number;
  change(text: string): void;
}) {
  const { label, text, steps, number, rows = 4, change } = props;
  const options = [
    ['{{before}}', words.fromBefore],
    ['{{start}}', words.fromStart],
    ...steps.slice(0, number - 1).map((_, at) => [`{{${at + 1}}}`, words.fromStep(at + 1)]),
  ];
  return (
    <>
      <label>
        {label}
        <textarea rows={rows} value={text} onChange={(event) => change(event.target.value)} />
      </label>
      <select
        className="put-in"
        aria-label={words.putIn}
        value=""
        onChange={(event) =>
          change(`${text}${/\s$|^$/.test(text) ? '' : ' '}${event.target.value}`)
        }
      >
        <option value="">{words.putIn}</option>
        {options.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
    </>
  );
}

const Who = (props: { agents: Agent[]; id: string; label: string; change(id: string): void }) => (
  <label>
    {props.label}
    <select value={props.id} onChange={(event) => props.change(event.target.value)}>
      {!props.agents.some(({ id }) => id === props.id) && (
        <option value={props.id}>{words.deletedAgent}</option>
      )}
      {props.agents.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  </label>
);

function Test(props: {
  test: WorkflowTest;
  agents: Agent[];
  text: { steps: Step[]; number: number };
  change(test: WorkflowTest): void;
}) {
  const { test, agents, text, change } = props;
  return (
    <>
      <label>
        {words.testBy}
        <select
          value={test.by}
          onChange={(event) =>
            change(
              event.target.value === 'agent'
                ? { by: 'agent', agentId: agents[0]?.id ?? '', text: '' }
                : { by: 'words', text: '{{before}}', is: 'has', value: '' },
            )
          }
        >
          <option value="agent">{words.testByAgent}</option>
          <option value="words">{words.testByWords}</option>
        </select>
      </label>
      {test.by === 'agent' ? (
        <>
          <Words
            {...text}
            rows={2}
            label={words.testText}
            text={test.text}
            change={(now) => change({ ...test, text: now })}
          />
          <Who
            agents={agents}
            id={test.agentId}
            label={words.testModel}
            change={(agentId) => change({ ...test, agentId })}
          />
        </>
      ) : (
        <>
          <Words
            {...text}
            rows={1}
            label={words.testOf}
            text={test.text}
            change={(now) => change({ ...test, text: now })}
          />
          <label>
            {words.testIs}
            <select
              value={test.is}
              onChange={(event) => change({ ...test, is: event.target.value as typeof test.is })}
            >
              {Object.entries(words.tests).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {test.is !== 'empty' && (
            <label>
              {words.testValue}
              <input
                maxLength={1000}
                value={test.value}
                onChange={(event) => change({ ...test, value: event.target.value })}
              />
            </label>
          )}
        </>
      )}
    </>
  );
}

/** Everything about one step, and what comes after it. */
export function StepFields(props: {
  step: Step;
  steps: Step[];
  agents: Agent[];
  change(step: Step): void;
  lead(side: Side, to: string): void;
}) {
  const { step, steps, agents, change, lead } = props;
  const number = steps.findIndex(({ id }) => id === step.id) + 1;
  const agentId = 'agentId' in step ? step.agentId : (agents[0]?.id ?? '');
  const tools = useLoaded<Tool[]>(
    step.type === 'tool' || step.type === 'agent' ? `/api/agents/${agentId}/tools` : undefined,
  );
  const tool =
    step.type === 'tool' ? tools.value?.find(({ name }) => name === step.tool) : undefined;
  const text = { steps, number };

  const become = (type: Kind) => {
    const { id, at } = step;
    // Both sides of an "if" go where the line went, and the other way round.
    const to = after(step, sidesOf(step)[0]!);
    const next = { ...fresh(type, agentId), id, ...(at && { at }) };
    const sides = type === 'if' ? { yes: to, no: end } : { next: to };
    const kept = 'text' in step && 'text' in next ? { text: step.text } : {};
    change({ ...next, ...sides, ...kept } as Step);
  };
  return (
    <div className="step-fields">
      <label>
        {words.stepKind}
        <select value={step.type} onChange={(event) => become(event.target.value as Kind)}>
          {Object.entries(words.stepKinds).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {(step.type === 'agent' || step.type === 'tool') && (
        <Who
          agents={agents}
          id={step.agentId}
          label={step.type === 'agent' ? words.who : words.whoseTools}
          change={(id) =>
            change(
              step.type === 'tool'
                ? { ...step, agentId: id, tool: '', input: {} }
                : { ...step, agentId: id },
            )
          }
        />
      )}
      {step.type === 'tool' && (
        <>
          <label>
            {words.tool}
            <select
              value={step.tool}
              onChange={(event) => change({ ...step, tool: event.target.value, input: {} })}
            >
              <option value="">{words.chooseTool}</option>
              {step.tool && !tool && <option value={step.tool}>{plain(step.tool)}</option>}
              {tools.value?.map(({ name }) => (
                <option key={name} value={name}>
                  {plain(name)}
                </option>
              ))}
            </select>
          </label>
          {tools.value?.length === 0 && <p className="quiet">{words.noToolsYet}</p>}
          {tools.problem && <p className="notice">{tools.problem}</p>}
          {tool && (
            <>
              <p className="quiet">{tool.description.slice(0, 300)}</p>
              <ToolInput
                // The numbers in it change with the place of the step.
                key={`${tool.name}/${number}`}
                tool={tool}
                input={step.input}
                change={(input) => change({ ...step, input })}
              />
              <p className="quiet">{words.passOn}</p>
            </>
          )}
        </>
      )}
      {(step.type === 'agent' || step.type === 'approval') && (
        <Words
          {...text}
          label={step.type === 'agent' ? words.task : words.askYou}
          text={step.text}
          change={(now) => change({ ...step, text: now })}
        />
      )}
      {step.type === 'agent' && (
        <p className="quiet">
          {words.agentGetsIt} {tools.value && words.canUseTools(tools.value.length)}{' '}
          <a href={`#/agent/${agentId}/tools`}>{words.itsTools}</a>
        </p>
      )}
      {step.type === 'if' && (
        <Test
          test={step.test}
          agents={agents}
          text={text}
          change={(test) => change({ ...step, test })}
        />
      )}
      {sidesOf(step).map((side) => (
        <label key={side}>
          {words.leadsTo[side]}
          <select value={after(step, side)} onChange={(event) => lead(side, event.target.value)}>
            <option value={end}>{words.flowEnd}</option>
            {steps.map(
              (one, at) =>
                !reaches(steps, one.id, step.id) && (
                  <option key={one.id} value={one.id}>
                    {`${at + 1}. ${saying(one, agents).slice(0, 60)}`}
                  </option>
                ),
            )}
          </select>
        </label>
      ))}
    </div>
  );
}
