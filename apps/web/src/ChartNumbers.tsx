import type { SlideChart } from '@netrobot/api';
import { useState } from 'react';
import { Icon } from './Icon.js';
import { words } from './words.js';

export const chartTypes = ['bar', 'line', 'pie'] as const;
export const newChart = (): SlideChart => ({
  type: 'bar',
  labels: ['A', 'B', 'C'],
  series: [{ name: '', values: [1, 2, 3] }],
});

/** Which kind of chart it is. */
export const ChartType = (props: {
  type: SlideChart['type'];
  change(type: SlideChart['type']): void;
}) => (
  <select
    aria-label={words.chartType}
    value={props.type}
    onChange={(event) => props.change(event.target.value as SlideChart['type'])}
  >
    {chartTypes.map((one) => (
      <option key={one} value={one}>
        {words.chartTypes[one]}
      </option>
    ))}
  </select>
);

/** A number while it is typed, so that "-" and "1." do not vanish. */
function NumberField(props: { label: string; value: number; change(value: number): void }) {
  const [typed, setTyped] = useState<string>();
  return (
    <input
      inputMode="decimal"
      aria-label={props.label}
      value={typed ?? String(props.value)}
      onChange={(event) => {
        setTyped(event.target.value);
        const value = Number(event.target.value.replace(',', '.'));
        if (event.target.value.trim() !== '' && Number.isFinite(value)) props.change(value);
      }}
      onBlur={() => setTyped(undefined)}
    />
  );
}

/** The names and numbers of a chart, in a small table. */
export function ChartNumbers({
  chart,
  change,
}: {
  chart: SlideChart;
  change(chart: SlideChart): void;
}) {
  const { type, labels, series } = chart;
  const setSeries = (n: number, part: Partial<SlideChart['series'][number]>) =>
    change({ ...chart, series: series.map((one, at) => (at === n ? { ...one, ...part } : one)) });
  const dropLabel = (n: number) =>
    change({
      ...chart,
      labels: labels.filter((_, at) => at !== n),
      series: series.map((one) => ({ ...one, values: one.values.filter((_, at) => at !== n) })),
    });
  return (
    <fieldset className="chart-numbers">
      <legend>{words.chartNumbers}</legend>
      <label>
        {words.chartType}{' '}
        <select
          value={type}
          onChange={(event) => change({ ...chart, type: event.target.value as SlideChart['type'] })}
        >
          {(['bar', 'line', 'pie'] as const).map((one) => (
            <option key={one} value={one}>
              {words.chartTypes[one]}
            </option>
          ))}
        </select>
      </label>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <td />
              {series.map((one, n) => (
                <th key={n}>
                  <input
                    aria-label={words.chartName(n + 1)}
                    placeholder={words.chartName(n + 1)}
                    maxLength={100}
                    value={one.name}
                    onChange={(event) => setSeries(n, { name: event.target.value })}
                  />
                </th>
              ))}
              <td />
            </tr>
          </thead>
          <tbody>
            {labels.map((label, at) => (
              <tr key={at}>
                <th>
                  <input
                    aria-label={words.chartLabel(at + 1)}
                    maxLength={100}
                    value={label}
                    onChange={(event) =>
                      change({
                        ...chart,
                        labels: labels.map((one, n) => (n === at ? event.target.value : one)),
                      })
                    }
                  />
                </th>
                {series.map((one, n) => (
                  <td key={n}>
                    <NumberField
                      label={words.chartValue(one.name, label)}
                      value={one.values[at] ?? 0}
                      change={(value) =>
                        setSeries(n, { values: one.values.map((v, m) => (m === at ? value : v)) })
                      }
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    className="plain"
                    aria-label={words.remove(label)}
                    title={words.takeAway}
                    disabled={labels.length === 1}
                    onClick={() => dropLabel(at)}
                  >
                    <Icon name="close" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="slide-buttons">
        <button
          type="button"
          disabled={labels.length >= 60}
          onClick={() =>
            change({
              ...chart,
              labels: [...labels, ''],
              series: series.map((one) => ({ ...one, values: [...one.values, 0] })),
            })
          }
        >
          {words.addLabel}
        </button>
        {type !== 'pie' && (
          <>
            <button
              type="button"
              disabled={series.length >= 8}
              onClick={() =>
                change({
                  ...chart,
                  series: [...series, { name: '', values: labels.map(() => 0) }],
                })
              }
            >
              {words.addSeries}
            </button>
            {series.length > 1 && (
              <button
                type="button"
                onClick={() => change({ ...chart, series: series.slice(0, -1) })}
              >
                {words.remove(series.at(-1)!.name || words.chartName(series.length))}
              </button>
            )}
          </>
        )}
      </p>
    </fieldset>
  );
}
