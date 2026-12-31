import type { CodeChat, CodeDiff, CodeItem, CodeNews, CodeProjects } from '@netrobot/api';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Box, Boxes } from './Box.js';
import { Drop } from './Drop.js';
import { Icon } from './Icon.js';
import { ChooseFolder } from './Libraries.js';
import { Reply } from './Reply.js';
import { words } from './words.js';
import { served } from './base.js';

const at = (folder: string, id?: string) =>
  `#/code/${encodeURIComponent(folder)}${id === undefined ? '' : `/${id}`}`;
const query = (given: Record<string, string>) => new URLSearchParams(given).toString();
const nameOf = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

/** Chats with Netro Code about the projects on this computer. */
interface Props {
  folder: string;
  chatId: string | undefined;
  reloadState: () => Promise<void>;
}

export function CodeScreen(props: Omit<Props, 'folder'> & { folder: string | undefined }) {
  const folder = props.folder ? decodeURIComponent(props.folder) : undefined;
  if (folder === undefined) return <Projects />;
  return <Project key={`${folder}/${props.chatId ?? ''}`} {...props} folder={folder} />;
}

function Projects() {
  const { value, problem } = useLoaded<CodeProjects>('/api/code/projects');
  const [choosing, setChoosing] = useState(false);
  return (
    <section>
      <h1>{words.code}</h1>
      <p className="quiet">{words.codeAbout}</p>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {!value && !problem && <p className="quiet">{words.loading}</p>}
      {value && !value.installed && (
        <div className="card">
          <p>
            {words.codeMissing}{' '}
            <a
              href="https://github.com/ya-spark/netro-code#install"
              target="_blank"
              rel="noreferrer"
            >
              {words.codeInstall}
            </a>
          </p>
          <p>{words.codeInstallThen}</p>
        </div>
      )}
      {value?.installed && (
        <div className="card">
          <h2>{words.codeProjects}</h2>
          {value.projects.length === 0 && <p className="quiet">{words.codeNoProjects}</p>}
          <ul className="folders projects">
            {value.projects.map(({ name, root }) => (
              <li key={root}>
                <a href={at(root)}>
                  <Icon name="libraries" />
                  <span>
                    <b>{name}</b>
                    <span className="quiet">{root}</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
          {choosing ? (
            <ChooseFolder
              close={() => setChoosing(false)}
              choose={async (path) => {
                location.hash = at(path);
              }}
            />
          ) : (
            <button type="button" onClick={() => setChoosing(true)}>
              <Icon name="plus" /> {words.codeOpen}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** The lines of a change, in the colours that everyone knows. */
export function Diff({ diff }: { diff: CodeDiff }) {
  const looks: Record<string, string> = { '+': 'added', '-': 'removed', '@': 'quiet' };
  return (
    <figure className="diff">
      <figcaption>{diff.path}</figcaption>
      <pre>
        {diff.lines.split('\n').map((line, index) => (
          <span key={index} className={looks[line[0] ?? '']}>
            {line}
            {'\n'}
          </span>
        ))}
      </pre>
    </figure>
  );
}

type Step = Extract<CodeItem, { type: 'step' }>;
const icons = { doing: 'dots', done: 'tick', failed: 'close' } as const;

function StepLine({ step }: { step: Step }) {
  const line = (
    <>
      <Icon name={icons[step.state]} />
      <span>{step.title}</span>
    </>
  );
  if (!step.diffs && !step.text) return <p className={`step ${step.state}`}>{line}</p>;
  return (
    <details className={`step ${step.state}`}>
      <summary>{line}</summary>
      {step.text && <pre>{step.text}</pre>}
      {step.diffs?.map((diff) => (
        <Diff key={diff.path} diff={diff} />
      ))}
    </details>
  );
}

/** What was said and done in a chat, kept up to date by the server. */
function useNews(folder: string, id: string | undefined) {
  const [now, setNow] = useState<CodeNews>();
  const [lost, setLost] = useState<string>();
  useEffect(() => {
    if (id === undefined) return;
    const address = `/api/code/events?${query({ folder, id })}`;
    let events: EventSource | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      events = new EventSource(served(address));
      events.onmessage = ({ data }) => {
        const news = JSON.parse(data as string) as CodeNews;
        setLost(undefined);
        setNow((before) => ({
          ...news,
          items: [...(before?.items ?? []).slice(0, news.from), ...news.items],
        }));
      };
      events.onerror = () => {
        // The browser tries again by itself, but not after the server said no.
        if (events?.readyState !== EventSource.CLOSED) return setLost(words.codeLost);
        // An event stream does not say why, so it is asked for in another way.
        void call(`/api/code/chats?${query({ folder })}`).then(
          () => {
            setLost(words.codeLost);
            again = setTimeout(open, 3000);
          },
          (error: Error) => setLost(error.message),
        );
      };
    };
    open();
    return () => {
      clearTimeout(again);
      events?.close();
    };
  }, [folder, id]);
  return { now, lost };
}

function Project({ folder, chatId, reloadState }: Props) {
  const chats = useLoaded<CodeChat[]>(`/api/code/chats?${query({ folder })}`);
  const { now, lost } = useNews(folder, chatId);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  /** Whether the newest is in sight. Someone who reads further up stays there. */
  const atEnd = useRef(true);
  useEffect(() => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight;
  }, [now]);
  const { reload } = chats;
  const working = now?.working === true;
  // It gets its name from the first message.
  useEffect(() => void reload(), [working, reload]);
  // The menu counts the questions.
  const asked = now?.question?.id;
  useEffect(() => void reloadState(), [asked, reloadState]);

  const act = useCallback(async (work: () => Promise<unknown>) => {
    setProblem(undefined);
    setBusy(true);
    try {
      await work();
      return true;
    } catch (error) {
      setProblem((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  const post = (path: string, more: object = {}) =>
    act(() => call(`/api/code/${path}`, 'POST', { folder, id: chatId, ...more }));
  const say = (text: string) => {
    atEnd.current = true;
    return post('messages', { text });
  };
  const begin = () =>
    act(async () => {
      const { id } = await call<{ id: string }>('/api/code/chats', 'POST', { folder });
      // The way back from there is to the projects.
      if (chatId === undefined) location.replace(at(folder, id));
      else location.hash = at(folder, id);
    });
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (text.trim() && !working && (await say(text))) setText('');
  };

  // Someone who opens a project wants to begin, or to go on in a chat from the list.
  const begun = useRef(false);
  const opened = chats.value !== undefined;
  useEffect(() => {
    if (chatId !== undefined || !opened || begun.current) return;
    begun.current = true;
    void begin();
  });

  const { question } = now ?? {};
  const said =
    problem ?? now?.problem ?? lost ?? (chatId === undefined ? chats.problem : undefined);
  const hasChanges = now?.items.some((item) => item.type === 'step' && item.diffs);
  return (
    <section className="chat coding">
      <div className="talk">
        <header>
          <a
            className="button plain"
            href="#/code"
            aria-label={words.codeAll}
            title={words.codeAll}
          >
            <Icon name="code" />
          </a>
          <div className="who">
            <h1>{nameOf(folder)}</h1>
            <p className="quiet">{folder}</p>
          </div>
          <span className="gap" />
          {now?.options.map((option) => (
            <select
              key={option.id}
              className="model"
              aria-label={option.name}
              title={
                option.choices.find(({ value }) => value === option.value)?.about ?? option.name
              }
              value={option.value}
              disabled={busy}
              onChange={(event) =>
                void post('options', { option: option.id, value: event.target.value })
              }
            >
              {option.choices.map(({ value, name }) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          ))}
          <Drop icon="history" label={words.pastChats}>
            {chats.value?.length === 0 && <p className="quiet">{words.noChats}</p>}
            {chats.value?.map(({ id, title, updatedAt }) => (
              <a key={id} href={at(folder, id)} aria-current={id === chatId ? 'page' : undefined}>
                <span className="name">{title}</span>
                {updatedAt && (
                  <time className="quiet" dateTime={updatedAt}>
                    {new Date(updatedAt).toLocaleDateString(undefined, {
                      day: 'numeric',
                      month: 'short',
                    })}
                  </time>
                )}
              </a>
            ))}
          </Drop>
          <button
            type="button"
            className="plain"
            aria-label={words.codeNew}
            title={words.codeNew}
            disabled={busy}
            onClick={() => void begin()}
          >
            <Icon name="compose" />
          </button>
        </header>

        <div
          className="messages"
          aria-live="polite"
          ref={list}
          onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
            atEnd.current = scrollHeight - scrollTop - clientHeight < 80;
          }}
        >
          {!now && !said && <p className="quiet">{words.loading}</p>}
          {now?.items.length === 0 && (
            <div className="hello">
              <p>{words.codeHello(nameOf(folder))}</p>
            </div>
          )}
          {now?.items.map((item, index) =>
            item.type === 'step' ? (
              <StepLine key={index} step={item} />
            ) : (
              <article key={index} className={item.type}>
                <div>{item.type === 'user' ? <p>{item.text}</p> : <Reply text={item.text} />}</div>
              </article>
            ),
          )}
          {question && (
            <Boxes>
              <Box
                key={question.id}
                lead={words.codeAsks}
                title={question.title}
                actions={question.options.map(({ id, name, yes }, index) => (
                  <button
                    key={id}
                    type="button"
                    className={yes && index === 0 ? 'primary' : ''}
                    disabled={busy}
                    onClick={() => void post('answers', { questionId: question.id, optionId: id })}
                  >
                    {name}
                  </button>
                ))}
                fields={
                  <>
                    {question.text && <pre>{question.text}</pre>}
                    {question.diffs.map((diff) => (
                      <Diff key={diff.path} diff={diff} />
                    ))}
                  </>
                }
              />
            </Boxes>
          )}
          {working && !question && <p className="quiet working">{words.working}</p>}
        </div>

        {said && (
          <p className="notice" role="alert">
            {said}
          </p>
        )}
        <form onSubmit={(event) => void send(event)}>
          <textarea
            aria-label={words.codeType}
            placeholder={words.codeType}
            rows={1}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
          />
          {hasChanges && !working && (
            <>
              <button type="button" className="plain" onClick={() => void say('/review')}>
                {words.codeReview}
              </button>
              <button type="button" className="plain" onClick={() => void say('/undo')}>
                {words.codeUndo}
              </button>
            </>
          )}
          <span className="gap" />
          {working ? (
            <button type="button" onClick={() => void post('stop')}>
              {words.stop}
            </button>
          ) : (
            <button
              type="submit"
              className="send"
              aria-label={words.send}
              title={words.send}
              disabled={!text.trim() || !now || busy}
            >
              <Icon name="send" />
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
