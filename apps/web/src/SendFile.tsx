import type { ArtefactRow } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import type { UsersView } from './Share.js';
import { words } from './words.js';

/** An email with the artefact as a file. All of it is on the screen, and goes when Send is pressed. */
export function SendFile(props: {
  row: ArtefactRow;
  save(): Promise<boolean>;
  /** Opens what shares it with a link instead. */
  share(): void;
}) {
  const { row, save, share } = props;
  const mail = useLoaded<UsersView>('/api/users');
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState(row.name);
  const [text, setText] = useState(words.mailStart(row.name));
  const [as, setAs] = useState<'pdf' | 'own'>('pdf');
  const [state, setState] = useState<'open' | 'busy' | 'sent'>('open');
  const [problem, setProblem] = useState<string>();
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setState('busy');
    setProblem(undefined);
    try {
      if (!(await save())) throw new Error(words.saveStates.failed);
      await call(`/api/artefacts/${row.id}/send`, 'POST', { to, subject, text, as });
      setState('sent');
    } catch (error) {
      setState('open');
      setProblem((error as Error).message);
    }
  };

  if (!mail.value) return <p className="quiet">{mail.problem ?? words.loading}</p>;
  if (state === 'sent') {
    return (
      <div className="share">
        <p role="status">{words.sentTo(to)}</p>
        <button
          type="button"
          onClick={() => {
            setTo('');
            setState('open');
          }}
        >
          {words.sendAnother}
        </button>
      </div>
    );
  }
  const canSend = mail.value.mail;
  return (
    <div className="share">
      {!canSend && <p className="notice">{words.connectGmail}</p>}
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <form onSubmit={(event) => void send(event)}>
        <label>
          {words.mailTo}
          <input
            required
            inputMode="email"
            autoCapitalize="none"
            maxLength={10_000}
            placeholder={words.mailToHint}
            value={to}
            onChange={(event) => setTo(event.target.value)}
          />
        </label>
        <label>
          {words.mailSubject}
          <input
            required
            maxLength={400}
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
          />
        </label>
        <label>
          {words.mailText}
          <textarea
            required
            rows={7}
            maxLength={20_000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <label>
          {words.mailFile}
          <select value={as} onChange={(event) => setAs(event.target.value as typeof as)}>
            <option value="pdf">{words.pdfCannotChange}</option>
            <option value="own">{words.ownCanChange[row.kind]}</option>
          </select>
        </label>
        <button type="submit" className="primary" disabled={!canSend || state === 'busy'}>
          {state === 'busy' ? words.sendingMail : words.sendFromGmail}
        </button>
        <p className="about">
          {words.orShareIt}{' '}
          <button type="button" className="plain" onClick={share}>
            {words.shareIt}
          </button>
        </p>
      </form>
    </div>
  );
}
