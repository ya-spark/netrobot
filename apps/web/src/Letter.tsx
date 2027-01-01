import type { Letter } from '@netrobot/api';
import { useState } from 'react';
import { call } from './api.js';
import { words } from './words.js';

/** An email as it will go. The person sends it from their own Gmail, or copies it. */
export function LetterCard(props: { letter: Letter; canSend: boolean; close(): void }) {
  const { letter, canSend, close } = props;
  const [state, setState] = useState<'open' | 'busy' | 'sent' | 'copied'>('open');
  const [problem, setProblem] = useState<string>();
  const send = async () => {
    setState('busy');
    setProblem(undefined);
    try {
      await call('/api/mail', 'POST', letter);
      setState('sent');
    } catch (error) {
      setState('open');
      setProblem((error as Error).message);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(letter.text);
      setState('copied');
    } catch {
      setProblem(words.copyByHand);
    }
  };
  return (
    <div className="letter" role="group" aria-label={words.letterTo(letter.to)}>
      <p className="about">
        {words.letterTo(letter.to)}
        <br />
        <b>{letter.subject}</b>
      </p>
      <p className="as-is">{letter.text}</p>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {state === 'sent' ? (
        <p role="status">{words.letterSent}</p>
      ) : (
        <p className="choice">
          {canSend && (
            <button
              type="button"
              className="primary"
              disabled={state === 'busy'}
              onClick={() => void send()}
            >
              {words.sendFromGmail}
            </button>
          )}
          <button type="button" className={canSend ? '' : 'primary'} onClick={() => void copy()}>
            {state === 'copied' ? words.copied : words.copyText}
          </button>
        </p>
      )}
      {!canSend && <p className="about">{words.connectGmail}</p>}
      <button type="button" className="plain" onClick={close}>
        {words.close}
      </button>
    </div>
  );
}
