import { diagramFrom, diagramStarts, type DiagramStart, isMistake } from '@netrobot/api';
import { Mistake } from './Diagram.js';
import { words } from './words.js';

/** The text of a diagram, to change it. What is wrong in it is said below. */
export function DiagramText({ text, change }: { text: string; change(text: string): void }) {
  const made = diagramFrom(text);
  const lines = text.split('\n').length;
  return (
    <fieldset className="diagram-text">
      <legend>{words.diagramText}</legend>
      <textarea
        aria-label={words.diagramText}
        spellCheck={false}
        maxLength={20_000}
        rows={Math.min(16, Math.max(5, lines + 1))}
        value={text}
        onChange={(event) => change(event.target.value)}
      />
      {isMistake(made) && (
        <div role="status">
          <Mistake mistake={made} />
        </div>
      )}
      <p className="quiet">{words.diagramNote}</p>
      <p className="slide-buttons">
        <span className="quiet">{words.diagramStart}</span>
        {(Object.keys(diagramStarts) as DiagramStart[]).map((one) => (
          <button key={one} type="button" onClick={() => change(diagramStarts[one])}>
            {words.diagramStarts[one]}
          </button>
        ))}
      </p>
      <details>
        <summary>{words.diagramHelp}</summary>
        <dl>
          {words.diagramForms.map(([form, meaning]) => (
            <div key={form}>
              <dt>
                <code>{form}</code>
              </dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>
      </details>
    </fieldset>
  );
}
