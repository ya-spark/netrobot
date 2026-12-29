import type { Agent, Costs } from '@netro-runtime/contracts';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { words } from './words.js';

/** An estimate, so small amounts are not shown as nothing. */
export const money = (amount: number) =>
  amount > 0 && amount < 0.01 ? words.underACent : `$${amount.toFixed(2)}`;

export function AgentCost({ agentId }: { agentId: string }) {
  const { value } = useLoaded<Costs>('/api/costs', 10_000);
  if (!value) return null;
  const cost = value.agents.find((item) => item.agentId === agentId)?.cost ?? 0;
  return <p className="quiet">{words.agentCost(money(cost))}</p>;
}

function CapForm(props: {
  path: string;
  label: string;
  note: string;
  cap: number | null;
  reload(): Promise<void>;
}) {
  const { cap, reload } = props;
  const [typed, setTyped] = useState(String(cap ?? ''));
  const [problem, setProblem] = useState<string>();

  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      await call(props.path, 'PUT', { cap: typed === '' ? null : Number(typed) });
      setProblem(undefined);
      await reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)}>
      <label>
        {props.label}
        <input
          type="number"
          min={0}
          step="any"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
      <p className="quiet">{props.note}</p>
      <button type="submit">{words.save}</button>
      {typed === String(cap ?? '') && cap !== null && <span role="status">{words.saved}</span>}
      {problem && <p className="notice">{problem}</p>}
    </form>
  );
}

function PriceForm(model: { pluginId: string; model: string; reload(): Promise<void> }) {
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [problem, setProblem] = useState<string>();

  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      await call('/api/costs/price', 'PUT', {
        pluginId: model.pluginId,
        model: model.model,
        price: { input: Number(input), output: Number(output) },
      });
      await model.reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  }

  const amount = (value: string, set: (value: string) => void, label: string) => (
    <label>
      {label}
      <input
        type="number"
        min={0}
        step="any"
        required
        value={value}
        onChange={(event) => set(event.target.value)}
      />
    </label>
  );

  return (
    <form onSubmit={(event) => void save(event)}>
      <p>{words.notCounted(model.model)}</p>
      {amount(input, setInput, words.inputPrice)}
      {amount(output, setOutput, words.outputPrice)}
      <button type="submit">{words.save}</button>
      {problem && <p className="notice">{problem}</p>}
    </form>
  );
}

export function CostsCard({ agents }: { agents: Agent[] }) {
  const { value, problem, reload } = useLoaded<Costs>('/api/costs', 10_000);
  const name = (id: string) =>
    id === '' ? words.other : (agents.find((agent) => agent.id === id)?.name ?? words.deleted);
  return (
    <article className="card">
      <h2>{words.costs}</h2>
      <p className="quiet">{words.costsNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {value && (
        <>
          <p className="figure">
            {money(value.total)} <span className="quiet">{words.thisMonth}</span>
          </p>
          {value.agents.length > 0 && (
            <table>
              <tbody>
                {value.agents.map(({ agentId, cost }) => (
                  <tr key={agentId}>
                    <td>{name(agentId)}</td>
                    <td>{money(cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {value.uncounted.map(({ pluginId, model }) => (
            <PriceForm
              key={`${pluginId}/${model}`}
              pluginId={pluginId}
              model={model}
              reload={reload}
            />
          ))}
          <CapForm
            path="/api/costs/cap"
            label={words.cap}
            note={words.noCap}
            cap={value.cap}
            reload={reload}
          />
          <CapForm
            path="/api/costs/job-cap"
            label={words.jobCap}
            note={words.noJobCap}
            cap={value.jobCap}
            reload={reload}
          />
        </>
      )}
    </article>
  );
}
