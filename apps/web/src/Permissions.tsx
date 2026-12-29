import type { Agent, Permission, RuleView, ToolServer } from '@netro-runtime/contracts';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { words } from './words.js';

type Effect = Extract<Permission['action'], { effect: unknown }>['effect'];

/** A tool is "server.tool", and everything with one effect is "*effect". */
const toText = (action: Permission['action']) =>
  typeof action === 'string' ? action : `*${action.effect}`;
const toAction = (text: string): Permission['action'] =>
  text.startsWith('*') ? { effect: text.slice(1) as Effect } : text;

function RuleForm(props: {
  rule?: RuleView;
  agents: Agent[];
  servers: ToolServer[];
  reload(): Promise<void>;
  marked?: boolean;
}) {
  const { rule, agents, servers, reload } = props;
  const [agentId, setAgentId] = useState(rule?.agentId ?? 'every');
  const [action, setAction] = useState(rule ? toText(rule.action) : '*send');
  const [answer, setAnswer] = useState<Permission['answer']>(rule?.answer ?? 'ask');
  const [until, setUntil] = useState(rule?.until?.slice(0, 10) ?? '');
  const [problem, setProblem] = useState<string>();

  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
      await reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  function save(event: FormEvent) {
    event.preventDefault();
    void work(() =>
      call('/api/rules', 'PUT', {
        ...(rule && { id: rule.id }),
        answer,
        rule: {
          agentId,
          action: toAction(action),
          only: rule?.only ?? {},
          // To the end of that day, in the person's own time.
          ...(until && { until: new Date(`${until}T23:59:59`).toISOString() }),
        },
      }),
    );
  }

  const tools = servers.flatMap((server) =>
    server.tools.map((tool) => ({
      value: `${server.id}.${tool.name}`,
      label: `${server.name}: ${tool.name}`,
    })),
  );
  const known = action.startsWith('*') || tools.some(({ value }) => value === action);

  return (
    <Fold
      title={rule ? rule.text : words.addRule}
      about={rule?.until && words.untilDay(new Date(rule.until).toLocaleDateString())}
      open={props.marked}
      marked={props.marked}
    >
      <form onSubmit={save}>
        <div className="fields">
          <label>
            {words.who}
            <select value={agentId} onChange={(event) => setAgentId(event.target.value)}>
              <option value="every">{words.everyAgent}</option>
              {agents.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {words.what}
            <select value={action} onChange={(event) => setAction(event.target.value)}>
              {Object.entries(words.effects).map(([effect, label]) => (
                <option key={effect} value={`*${effect}`}>
                  {label}
                </option>
              ))}
              {tools.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
              {!known && <option value={action}>{rule?.text}</option>}
            </select>
          </label>
          <label>
            {words.answer}
            <select
              value={answer}
              onChange={(event) => setAnswer(event.target.value as Permission['answer'])}
            >
              {Object.entries(words.answers).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            {words.until}
            <input type="date" value={until} onChange={(event) => setUntil(event.target.value)} />
          </label>
        </div>
        <button type="submit">{rule ? words.save : words.add}</button>
        {rule && (
          <button
            type="button"
            className="danger"
            onClick={() => void work(() => call(`/api/rules/${rule.id}`, 'DELETE'))}
          >
            {words.forget}
          </button>
        )}
        {problem && <p className="notice">{problem}</p>}
      </form>
    </Fold>
  );
}

export function Permissions({ agents, ruleId }: { agents: Agent[]; ruleId?: string }) {
  const rules = useLoaded<RuleView[]>('/api/rules');
  const servers = useLoaded<ToolServer[]>('/api/servers');
  return (
    <section>
      <h1>{words.permissions}</h1>
      <p className="quiet">{words.usualRule}</p>
      {rules.problem && <p className="notice">{rules.problem}</p>}
      {ruleId && rules.value && !rules.value.some(({ id }) => id === ruleId) && (
        <p className="notice">{words.ruleGone}</p>
      )}
      <RuleForm agents={agents} servers={servers.value ?? []} reload={rules.reload} />
      {rules.value && rules.value.length > 0 && <h2>{words.yourRules}</h2>}
      {rules.value?.map((rule) => (
        <RuleForm
          key={rule.id}
          rule={rule}
          agents={agents}
          servers={servers.value ?? []}
          reload={rules.reload}
          marked={rule.id === ruleId}
        />
      ))}
    </section>
  );
}
