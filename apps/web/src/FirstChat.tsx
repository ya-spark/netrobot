import type { IntroStep, SentMessage, Tip } from '@netrobot/contracts/api';
import { useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Box, Boxes } from './Box.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

/** Answers one of the questions the main assistant asks at the start, in place of a message. */
export function Answer({ intro, done }: { intro: IntroStep; done(): Promise<void> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
      await done();
    } catch (error) {
      setProblem((error as Error).message);
    }
    setBusy(false);
  }
  const answer = (given: string | null) =>
    act(() =>
      call('/api/intro/answer', 'POST', {
        step: intro.step,
        answer: given,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    );
  const send = () => text.trim() && !busy && void answer(text);

  return (
    <>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <form
        className="answer"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {intro.choices.length > 0 && (
          <div className="files">
            {intro.choices.map((choice) => (
              <button
                key={choice.answer}
                type="button"
                disabled={busy}
                onClick={() => void answer(choice.answer)}
              >
                {choice.label}
              </button>
            ))}
          </div>
        )}
        {!intro.only && (
          <textarea
            autoFocus
            aria-label={words.yourAnswer}
            placeholder={words.yourAnswer}
            rows={1}
            maxLength={2000}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />
        )}
        <span className="quiet">{words.question(intro.step + 1, intro.of)}</span>
        <button type="button" className="plain" disabled={busy} onClick={() => void answer(null)}>
          {words.skipOne}
        </button>
        <button
          type="button"
          className="plain"
          disabled={busy}
          onClick={() => void act(() => call('/api/intro', 'DELETE'))}
        >
          {words.skipAll}
        </button>
        {!intro.only && (
          <button
            type="submit"
            className="send"
            aria-label={words.send}
            title={words.send}
            disabled={busy || !text.trim()}
          >
            <Icon name="send" />
          </button>
        )}
      </form>
    </>
  );
}

/** For someone who used NetroBot before there was a first chat, or whose first chat is gone. */
export function Offer({ done }: { done(): Promise<void> }) {
  const [problem, setProblem] = useState<string>();
  const act = (work: () => Promise<unknown>) =>
    void work()
      .then(done)
      .catch((error: Error) => setProblem(error.message));
  return (
    <Boxes>
      <Box
        title={words.offerIntro}
        problem={problem}
        actions={
          <>
            <button
              type="button"
              className="primary"
              onClick={() =>
                act(async () => {
                  const { agentId, chatId } = await call<
                    Pick<SentMessage, 'chatId'> & { agentId: string }
                  >('/api/intro', 'POST');
                  location.hash = `#/chat/${agentId}/${chatId}`;
                })
              }
            >
              {words.startIntro}
            </button>
            <button
              type="button"
              className="plain"
              onClick={() => act(() => call('/api/intro', 'DELETE'))}
            >
              {words.noThanks}
            </button>
          </>
        }
      />
    </Boxes>
  );
}

/** Now and then, something the person has not used yet. */
export function TipCard({ name, shown }: { name: string; shown(): void }) {
  const { value, reload } = useLoaded<{ tip: Tip | null }>('/api/tip');
  const tip = value?.tip;
  // It comes after the messages, and is loaded after them too.
  useEffect(() => {
    if (tip) shown();
  }, [tip?.id]);
  if (!tip) return null;
  const close = () => call(`/api/tip/${tip.id}`, 'DELETE').then(reload, reload);
  return (
    <Boxes>
      <Box
        lead={words.tipFrom(name)}
        title={tip.text}
        actions={
          <>
            <a className="button" href={`#/${tip.to}`} onClick={() => void close()}>
              {tip.label}
            </a>
            <button type="button" className="plain" onClick={() => void close()}>
              {words.notNow}
            </button>
            <button
              type="button"
              className="plain"
              onClick={() =>
                void call('/api/profile', 'PUT', {
                  tips: false,
                  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                }).then(reload, reload)
              }
            >
              {words.noTips}
            </button>
          </>
        }
      />
    </Boxes>
  );
}
