import { type Artefact, type ArtefactRow, rangeName, type Sheet } from '@netrobot/api';
import { useState } from 'react';
import { useLoaded } from './api.js';
import { chosenRange, Grid, type Selection } from './Grid.js';
import { Tabs } from './Sheets.js';
import { words } from './words.js';

/** Which cells of a sheet to show somewhere else. The server turns their place into an id. */
export interface PickedNumbers {
  sheet: string;
  part: string;
  name: string;
}

const first: Selection = { anchor: { row: 1, column: 1 }, end: { row: 1, column: 1 } };

/** The owner chooses a sheet, and then cells in it. */
export function PickNumbers({ pick }: { pick(numbers: PickedNumbers): void }) {
  const { value, problem } = useLoaded<ArtefactRow[]>('/api/artefacts');
  const [chosen, setChosen] = useState('');
  const sheets = value?.filter(({ kind }) => kind === 'sheet');
  const id = chosen || (sheets?.length === 1 ? sheets[0]!.id : '');
  const opened = useLoaded<Artefact>(id ? `/api/artefacts/${id}` : undefined);
  const [tabId, setTabId] = useState('');
  const [selection, setSelection] = useState(first);
  if (!sheets) return <p className="quiet">{problem ?? words.loading}</p>;
  if (sheets.length === 0) return <p className="quiet">{words.noSheets}</p>;
  const tabs = opened.value ? (opened.value.content as Sheet).tabs : [];
  const tab = tabs.find((one) => one.id === tabId) ?? tabs[0];
  const cells = tab ? rangeName(chosenRange(tab, selection)) : '';
  return (
    <div className="pick-numbers">
      <p className="quiet">{words.sheetNumbersNote}</p>
      <select
        aria-label={words.whichSheet}
        value={id}
        onChange={(event) => {
          setChosen(event.target.value);
          setSelection(first);
        }}
      >
        {!id && <option value="">{words.whichSheet}</option>}
        {sheets.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      {opened.problem && <p className="notice">{opened.problem}</p>}
      {tab && (
        <>
          <Grid tab={tab} room={false} selection={selection} select={setSelection} />
          <Tabs
            tabs={tabs}
            open={tab.id}
            choose={(id) => {
              setTabId(id);
              setSelection(first);
            }}
          />
          <button
            type="button"
            className="primary"
            onClick={() =>
              pick({
                sheet: id,
                part: `${tab.name}!${cells}`,
                name: `${opened.value!.name}, ${cells}`,
              })
            }
          >
            {words.putCells(cells)}
          </button>
        </>
      )}
    </div>
  );
}
