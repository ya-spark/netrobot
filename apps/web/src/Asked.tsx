import type { Asked, AskedValues } from '@netro-runtime/contracts';
import { type FormEvent, useState } from 'react';
import { call } from './api.js';
import { Box } from './Box.js';
import { words } from './words.js';

interface Choice {
  const: string;
  title?: string;
}

/** The few kinds of fields that MCP lets a service ask for. */
interface Field {
  type?: string;
  title?: string;
  description?: string;
  default?: string | number | boolean | string[];
  format?: string;
  enum?: string[];
  enumNames?: string[];
  oneOf?: Choice[];
  items?: { enum?: string[]; anyOf?: Choice[] };
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

export interface Row {
  name: string;
  label: string;
  field: Field;
  required: boolean;
  choices?: { value: string; label: string }[];
}

export function rowsOf(fields: Asked['fields']): Row[] {
  const { properties = {}, required = [] } = (fields ?? {}) as {
    properties?: Record<string, Field>;
    required?: string[];
  };
  return Object.entries(properties).map(([name, field]) => {
    const { title, enumNames, oneOf, items } = field;
    const plain = field.enum ?? items?.enum;
    const named = oneOf ?? items?.anyOf;
    const choices =
      plain?.map((value, at) => ({ value, label: enumNames?.[at] ?? value })) ??
      named?.map((one) => ({ value: one.const, label: one.title ?? one.const }));
    const row = { name, label: title ?? name, field, required: required.includes(name) };
    return choices ? { ...row, choices } : row;
  });
}

type Typed = Record<string, string | boolean | string[]>;

/** What the form starts with. */
export const startOf = (rows: Row[]): Typed =>
  Object.fromEntries(
    rows.map(({ name, field }) => {
      if (field.type === 'boolean') return [name, field.default === true];
      if (field.type === 'array') return [name, Array.isArray(field.default) ? field.default : []];
      return [name, field.default === undefined ? '' : String(field.default)];
    }),
  );

/** What goes to the service. A field that was left empty is left out. */
export function valuesOf(rows: Row[], typed: Typed): AskedValues {
  const values: AskedValues = {};
  for (const { name, field, required } of rows) {
    const value = typed[name]!;
    if (value === '' || (Array.isArray(value) && value.length === 0 && !required)) continue;
    if (field.type === 'number' || field.type === 'integer') values[name] = Number(value);
    else if (field.format === 'date-time') values[name] = new Date(value as string).toISOString();
    else values[name] = value;
  }
  return values;
}

const inputs: Record<string, string> = {
  email: 'email',
  uri: 'url',
  date: 'date',
  'date-time': 'datetime-local',
};

function Fill(props: { row: Row; value: Typed[string]; change(value: Typed[string]): void }) {
  const { row, value, change } = props;
  const { label, field, required, choices } = row;
  const note = field.description && <span className="quiet">{field.description}</span>;
  if (field.type === 'boolean') {
    return (
      <label className="check">
        <input
          type="checkbox"
          checked={value as boolean}
          onChange={(event) => change(event.target.checked)}
        />
        {label} {note}
      </label>
    );
  }
  if (field.type === 'array') {
    const chosen = value as string[];
    return (
      <fieldset>
        <legend>{label}</legend>
        {note}
        {choices?.map((choice) => (
          <label key={choice.value} className="check">
            <input
              type="checkbox"
              checked={chosen.includes(choice.value)}
              onChange={(event) =>
                change(
                  event.target.checked
                    ? [...chosen, choice.value]
                    : chosen.filter((one) => one !== choice.value),
                )
              }
            />
            {choice.label}
          </label>
        ))}
      </fieldset>
    );
  }
  const isNumber = field.type === 'number' || field.type === 'integer';
  return (
    <label>
      {label} {note}
      {choices ? (
        <select
          required={required}
          value={value as string}
          onChange={(event) => change(event.target.value)}
        >
          <option value="">{words.choose}</option>
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={isNumber ? 'number' : (inputs[field.format ?? ''] ?? 'text')}
          step={field.type === 'integer' ? 1 : 'any'}
          min={field.minimum}
          max={field.maximum}
          minLength={field.minLength}
          maxLength={field.maxLength}
          autoComplete="off"
          required={required}
          value={value as string}
          onChange={(event) => change(event.target.value)}
        />
      )}
    </label>
  );
}

/** What a service asks in the middle of a call, which waits for the answer. */
export function AskedBox({ asked, answered }: { asked: Asked; answered(): Promise<void> }) {
  const { id, service, tool, input, message, until } = asked;
  const rows = rowsOf(asked.fields);
  const [typed, setTyped] = useState(() => startOf(rows));
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function answer(values?: AskedValues) {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`/api/questions/${id}`, 'POST', { ...(values && { values }) });
      await answered();
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  }

  const time = new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void answer(valuesOf(rows, typed));
      }}
    >
      <Box
        lead={words.serviceAsks(service)}
        title={message}
        problem={problem}
        parts={[
          { label: words.askedDuring, text: tool },
          { label: words.askedWith, text: JSON.stringify(input, null, 2) },
        ]}
        fields={
          rows.length > 0 &&
          rows.map((row) => (
            <Fill
              key={row.name}
              row={row}
              value={typed[row.name]!}
              change={(value) => setTyped({ ...typed, [row.name]: value })}
            />
          ))
        }
        actions={
          <>
            <button type="submit" className="primary" disabled={busy}>
              {rows.length > 0 ? words.sendAnswer : words.yes}
            </button>
            <button type="button" disabled={busy} onClick={() => void answer()}>
              {words.no}
            </button>
          </>
        }
      >
        <p className="quiet">{words.askedUntil(time)}</p>
      </Box>
    </form>
  );
}
