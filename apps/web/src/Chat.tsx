import type { Agent, Chat as ChatInfo, ChatFile, JobEvent, Page } from '@netro-runtime/contracts';
import type { ChatView, ProviderModels, SentMessage, Unseen } from '@netrobot/api';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { call, upload, useLoaded } from './api.js';
import { Questions, type QuestionsProps } from './Approvals.js';
import { Avatar } from './Avatar.js';
import { Answer, Offer, TipCard } from './FirstChat.js';
import { Copy } from './Copy.js';
import { Drop } from './Drop.js';
import { Icon } from './Icon.js';
import { begin, follow, type Live, writtenBy } from './live.js';
import { AgentPane, canShow, FilePane } from './Pane.js';
import { Reply } from './Reply.js';
import { RunBar } from './Schedules.js';
import { Trail } from './Trail.js';
import { words } from './words.js';
import { served } from './base.js';

interface Props {
  agent: Agent;
  chatId: string | undefined;
  /** Told while the agent is answering, so that its avatar lights up. */
  onSpeaking(speaking: boolean): void;
  /** What waits for an answer in this chat. */
  questions: QuestionsProps;
  /** Whether this is the main assistant, which asks who the person is and gives tips. */
  main: boolean;
  /** Whether the first chat is still to be had. */
  intro: boolean;
  reloadState(): Promise<void>;
  /** Chats with an answer that was not looked at, and runs. */
  unseen: Unseen;
}

/** The agent's earlier chats. */
function PastChats(props: {
  agentId: string;
  chatId: string | undefined;
  chats: ChatInfo[];
  unseen: string[];
}) {
  const others = props.unseen.filter((id) => id !== props.chatId);
  return (
    <Drop icon="history" label={words.pastChats}>
      {props.chats.length === 0 && <p className="quiet">{words.noChats}</p>}
      {props.chats.map(({ id, title, updatedAt }) => (
        <a
          key={id}
          href={`#/chat/${props.agentId}/${id}`}
          aria-current={id === props.chatId ? 'page' : undefined}
        >
          {others.includes(id) && (
            <span className="new-dot" role="img" aria-label={words.newAnswer} />
          )}
          <span className="name">{title}</span>
          <time className="quiet" dateTime={updatedAt}>
            {new Date(updatedAt).toLocaleDateString(undefined, {
              day: 'numeric',
              month: 'short',
            })}
          </time>
        </a>
      ))}
    </Drop>
  );
}

/** The files an answer came with. Each opens beside the chat. */
function FileCards({ files, open }: { files: ChatFile[]; open(id: string): void }) {
  return files.map((file) => (
    <button
      key={file.id}
      type="button"
      className="file-card"
      aria-label={words.openFile(file.name)}
      onClick={() => open(file.id)}
    >
      <Icon name="document" />
      <span>
        <b>{file.name}</b>
        {file.version! > 1 && <span className="quiet">{words.versionNumber(file.version!)}</span>}
      </span>
    </button>
  ));
}

/** Something the person attached. What the pane cannot show is downloaded. */
function Attached(props: { id: string; files: ChatFile[]; open(id: string): void }) {
  const { id, files, open } = props;
  const file = files.find((one) => one.id === id);
  const inside = (
    <>
      <Icon name="attach" /> {file?.name ?? words.attached}
    </>
  );
  return file && canShow(file) ? (
    <button type="button" className="file" onClick={() => open(id)}>
      {inside}
    </button>
  ) : (
    <a className="file" href={served(`/api/files/${id}`)}>
      {inside}
    </a>
  );
}

export function Chat(props: Props) {
  const { agent, chatId, onSpeaking, questions, main, intro, reloadState, unseen } = props;
  const chat = useLoaded<ChatView>(chatId && `/api/chats/${chatId}`);
  const chats = useLoaded<Page<ChatInfo>>(`/api/chats?agentId=${agent.id}`);
  const models = useLoaded<ProviderModels[]>('/api/models');
  const [live, setLive] = useState<Live>();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [problem, setProblem] = useState<string>();
  const [pane, setPane] = useState<'agent' | { fileId: string }>();
  const closePane = useCallback(() => setPane(undefined), []);
  const openFile = (fileId: string) => setPane({ fileId });
  const list = useRef<HTMLDivElement>(null);
  /** Whether the newest is in sight. Someone who reads further up stays there. */
  const atEnd = useRef(true);

  // Follow the job this chat is busy with.
  const job = chat.value?.jobs[0];
  const jobId = job?.job.id;
  const status = job?.status;
  const reload = chat.reload;
  useEffect(() => {
    if (!jobId) {
      setLive(undefined);
      return;
    }
    let now = begin(jobId, Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      timer = undefined;
      setLive(now);
    };
    setLive((before) => (before?.jobId === jobId ? before : now));
    // The browser connects again by itself, and then hears everything up to now.
    const events = new EventSource(served(`/api/jobs/${jobId}/events`));
    events.onmessage = ({ data }) => {
      const event = JSON.parse(data as string) as JobEvent;
      now = follow(now, event, Date.now());
      if (event.type === 'file' && matchMedia('(min-width: 64rem)').matches) {
        setPane({ fileId: event.file.id });
      }
      if (event.type === 'ended') {
        events.close();
        void reload();
      }
      // Words can come faster than they are worth drawing.
      timer ??= setTimeout(show, 40);
    };
    return () => {
      clearTimeout(timer);
      events.close();
    };
    // A new status means the job moved on, and there is more to follow.
  }, [jobId, status, reload]);

  const asked = questions.waiting.length + questions.changes.length + questions.asked.length;
  const running = live !== undefined && live.status === undefined && status !== 'failed';
  const speaking = running && live.text !== '';
  useEffect(() => onSpeaking(speaking), [speaking, onSpeaking]);
  // While something is under way, look again now and then.
  useEffect(() => {
    if (!jobId || status === 'failed') return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [jobId, status, reload]);
  const toEnd = () => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight;
  };
  useEffect(toEnd, [chat.value, live, asked]);

  // While the run of a schedule goes on, its line at the top follows.
  const run = chat.value?.run;
  const going = run?.state === 'started';
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => clearInterval(timer);
  }, [going, reload]);
  // What is in sight has been seen. The state is looked at often, also after a look elsewhere.
  useEffect(() => {
    if (!chatId || document.hidden) return;
    if (!run?.unseen && !unseen.chats.some((one) => one.chatId === chatId)) return;
    void call(`/api/chats/${chatId}/seen`, 'POST').then(() =>
      Promise.all([reload(), reloadState()]),
    );
  }, [chatId, run?.unseen, unseen, reload, reloadState]);
  // An answer that came just before leaving was seen too.
  useEffect(() => {
    if (!chatId) return;
    return () => {
      if (!document.hidden) void call(`/api/chats/${chatId}/seen`, 'POST').catch(() => undefined);
    };
  }, [chatId]);

  async function act(work: () => Promise<unknown>) {
    setProblem(undefined);
    try {
      await work();
      await reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!text.trim()) return;
    atEnd.current = true;
    await act(async () => {
      const sent = await call<SentMessage>(`/api/agents/${agent.id}/messages`, 'POST', {
        text,
        ...(chatId && { chatId }),
        ...(files.length > 0 && { files: files.map(({ id }) => id) }),
      });
      setText('');
      setFiles([]);
      location.hash = `#/chat/${agent.id}/${sent.chatId}`;
      void chats.reload();
    });
  }

  const asking = chat.value?.intro;
  const answered = async () => {
    await reload();
    await reloadState();
  };

  const redirect = () =>
    act(async () => {
      await call(`/api/jobs/${jobId}/redirect`, 'POST', { text });
      setText('');
    });
  const jobAction = (action: string) => act(() => call(`/api/jobs/${jobId}/${action}`, 'POST', {}));

  const choose = (value: string) =>
    act(async () => {
      const [pluginId, ...model] = value.split('/');
      await call(`/api/agents/${agent.id}`, 'PATCH', {
        model: { pluginId, model: model.join('/') },
      });
      await reloadState();
    });

  const answerAgain = (id: string) =>
    act(async () => {
      atEnd.current = true;
      await call(`/api/jobs/${id}/again`, 'POST', {});
    });

  const known = chat.value?.files ?? [];
  const chatFiles = [
    ...known,
    ...(live?.files ?? []).filter(({ id }) => !known.some((file) => file.id === id)),
  ];
  const all = chat.value?.messages ?? [];
  // While the same message is answered again, the answer it had is out of sight.
  const asks = all.findIndex(({ id }) => id === job?.job.messageId);
  const messages = all.filter(
    ({ from, jobId: by }, at) => !(asks >= 0 && at > asks && from === 'agent' && by !== jobId),
  );
  const last = messages.at(-1);
  // Its answer can be among the messages just before the job is known to have ended.
  const written = messages.some(({ from, jobId: by }) => from === 'agent' && by === jobId);
  const shown =
    live && live.jobId === jobId && !(written && status !== 'failed') ? live : undefined;

  const listed = models.value?.some(
    ({ pluginId, models }) =>
      pluginId === agent.model?.pluginId && models.some(({ id }) => id === agent.model?.model),
  );

  return (
    <section className="chat">
      <div className="talk">
        <header>
          <Avatar agent={agent} speaking={speaking} />
          <div className="who">
            <h1>{agent.name}</h1>
            {agent.role && <p className="quiet">{agent.role}</p>}
          </div>
          <button
            type="button"
            className="plain"
            aria-label={words.agentSettings}
            title={words.agentSettings}
            aria-expanded={pane === 'agent'}
            onClick={() => setPane(pane === 'agent' ? undefined : 'agent')}
          >
            <Icon name="settings" />
          </button>
          <span className="gap" />
          <select
            className="model"
            aria-label={words.model}
            title={words.model}
            value={agent.model ? `${agent.model.pluginId}/${agent.model.model}` : ''}
            onChange={(event) => void choose(event.target.value)}
          >
            <option value="" disabled>
              {words.chooseModel}
            </option>
            {/* Its provider may be out of reach just now, and the choice still stands. */}
            {agent.model && !listed && (
              <option value={`${agent.model.pluginId}/${agent.model.model}`}>
                {agent.model.model}
              </option>
            )}
            {models.value?.map((provider) => (
              <optgroup key={provider.pluginId} label={provider.name}>
                {provider.models.map((model) => (
                  <option key={model.id} value={`${provider.pluginId}/${model.id}`}>
                    {model.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <PastChats
            agentId={agent.id}
            chatId={chatId}
            chats={chats.value?.items ?? []}
            unseen={unseen.chats.map((one) => one.chatId)}
          />
          {chatId && (
            <button
              type="button"
              className="plain"
              aria-label={words.deleteChat}
              title={words.deleteChat}
              onClick={() => {
                if (!confirm(words.confirmDeleteChat)) return;
                void call(`/api/chats/${chatId}`, 'DELETE').then(() => {
                  location.hash = `#/chat/${agent.id}`;
                  void chats.reload();
                });
              }}
            >
              <Icon name="trash" />
            </button>
          )}
        </header>
        {run && <RunBar run={run} />}

        <div
          className="messages"
          aria-live="polite"
          ref={list}
          onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
            atEnd.current = scrollHeight - scrollTop - clientHeight < 80;
          }}
        >
          {!agent.model && <p className="notice">{words.noModel(agent.name)}</p>}
          {!chatId && agent.model && (
            <div className="hello">
              <Avatar agent={agent} />
              <p>{words.hello(agent.name)}</p>
            </div>
          )}
          {messages.map((message) => {
            const { id, from, jobId: by } = message;
            const trail = from === 'agent' && by && chat.value?.trails[by];
            return (
              <article key={id} className={from}>
                {from === 'agent' && <Avatar agent={agent} />}
                <div>
                  <h2>{from === 'user' ? words.you : agent.name}</h2>
                  {trail && <Trail trail={trail} />}
                  {from === 'user' ? <p>{message.text}</p> : <Reply text={message.text} />}
                  {message.files?.map((file) => (
                    <Attached key={file} id={file} files={chatFiles} open={openFile} />
                  ))}
                  {from === 'agent' && (
                    <FileCards files={writtenBy(chatFiles, by)} open={openFile} />
                  )}
                  <div className="under">
                    <Copy text={() => message.text} />
                    {from === 'agent' && by && message === last && !job && !asking && (
                      <button
                        type="button"
                        className="plain small"
                        aria-label={words.retry}
                        title={words.retry}
                        onClick={() => void answerAgain(by)}
                      >
                        <Icon name="again" />
                      </button>
                    )}
                    <time dateTime={message.at} title={new Date(message.at).toLocaleString()}>
                      {new Date(message.at).toLocaleTimeString(undefined, {
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </time>
                  </div>
                </div>
              </article>
            );
          })}
          {shown && (
            <article className="agent">
              <Avatar agent={agent} speaking={speaking} />
              <div>
                <h2>{agent.name}</h2>
                <Trail
                  trail={shown.trail}
                  since={running && !shown.text && status === 'running' ? shown.since : undefined}
                />
                {shown.text && <Reply text={shown.text} />}
                <FileCards files={writtenBy(chatFiles, jobId)} open={openFile} />
                {status === 'queued' && <p className="quiet working">{words.queued}</p>}
                {status === 'waiting' && (
                  <p className="quiet">
                    {asked > 0 ? words.waitingHere : <a href="#/approvals">{words.waiting}</a>}
                  </p>
                )}
                {status === 'failed' && (
                  <p className="notice" role="alert">
                    {shown.problem ?? words.failed}{' '}
                    <button type="button" onClick={() => void jobAction('retry')}>
                      {words.retry}
                    </button>
                  </p>
                )}
                {status === 'paused' && (
                  <button type="button" onClick={() => void jobAction('resume')}>
                    {words.carryOn}
                  </button>
                )}
                {status !== 'failed' && (
                  <button type="button" onClick={() => void jobAction('stop')}>
                    {words.stop}
                  </button>
                )}
              </div>
            </article>
          )}
          <Questions {...questions} />
          {main && intro && !chatId && <Offer done={reloadState} />}
          {main && !intro && !live && <TipCard name={agent.name} shown={toEnd} />}
        </div>

        {(problem ?? chat.problem) && (
          <p className="notice" role="alert">
            {problem ?? chat.problem}
          </p>
        )}
        {asking && <Answer key={asking.step} intro={asking} done={answered} />}
        <form hidden={asking !== undefined} onSubmit={(event) => void send(event)}>
          {files.length > 0 && (
            <div className="files">
              {files.map((file) => (
                <button
                  key={file.id}
                  type="button"
                  className="file"
                  aria-label={words.remove(file.name)}
                  onClick={() => setFiles(files.filter(({ id }) => id !== file.id))}
                >
                  {file.name} <Icon name="close" />
                </button>
              ))}
            </div>
          )}
          <textarea
            aria-label={words.typeHere(agent.name)}
            placeholder={words.typeHere(agent.name)}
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
          <label className="attach" title={words.attach}>
            <Icon name="attach" />
            <input
              type="file"
              aria-label={words.attach}
              multiple
              onChange={(event) => {
                const chosen = [...(event.target.files ?? [])];
                event.target.value = '';
                void act(async () => {
                  const added = await Promise.all(chosen.map(upload));
                  setFiles((before) => [...before, ...added]);
                });
              }}
            />
          </label>
          {running && (
            <button type="button" disabled={!text.trim()} onClick={() => void redirect()}>
              {words.redirect}
            </button>
          )}
          <button
            type="submit"
            className="send"
            aria-label={words.send}
            title={words.send}
            disabled={!text.trim() || !agent.model}
          >
            <Icon name="send" />
          </button>
        </form>
      </div>
      {pane === 'agent' && <AgentPane agent={agent} reload={reloadState} close={closePane} />}
      {typeof pane === 'object' && (
        <FilePane files={chatFiles} id={pane.fileId} close={closePane} />
      )}
    </section>
  );
}
