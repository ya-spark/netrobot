import type {
  Agent,
  Chat as ChatInfo,
  ChatView,
  JobEvent,
  Page,
  ProviderModels,
  SentMessage,
} from '@netrobot/contracts';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { call, upload, useLoaded } from './api.js';
import { Questions, type QuestionsProps } from './Approvals.js';
import { Avatar } from './Avatar.js';
import { Answer, Offer, TipCard } from './FirstChat.js';
import { Icon } from './Icon.js';
import { Reply } from './Reply.js';
import { words } from './words.js';

interface Live {
  jobId: string;
  text: string;
  steps: string[];
  problem?: string;
  status?: string;
}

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
}

/** The agent's earlier chats, in a list that opens over the page and moves nothing. */
function PastChats(props: { agentId: string; chatId: string | undefined; chats: ChatInfo[] }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const list = box.current;
      if (!list?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        list.querySelector('summary')?.focus();
      } else if (list.contains(event.target as Node)) return;
      list.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  return (
    <details className="past" ref={box}>
      <summary className="button">
        <Icon name="history" /> {words.pastChats}
      </summary>
      <div className="list">
        {props.chats.length === 0 && <p className="quiet">{words.noChats}</p>}
        {props.chats.map(({ id, title, updatedAt }) => (
          <a
            key={id}
            href={`#/chat/${props.agentId}/${id}`}
            aria-current={id === props.chatId ? 'page' : undefined}
            onClick={() => box.current?.removeAttribute('open')}
          >
            <span className="name">{title}</span>
            <time className="quiet" dateTime={updatedAt}>
              {new Date(updatedAt).toLocaleDateString(undefined, {
                day: 'numeric',
                month: 'short',
              })}
            </time>
          </a>
        ))}
      </div>
    </details>
  );
}

export function Chat(props: Props) {
  const { agent, chatId, onSpeaking, questions, main, intro, reloadState } = props;
  const chat = useLoaded<ChatView>(chatId && `/api/chats/${chatId}`);
  const chats = useLoaded<Page<ChatInfo>>(`/api/chats?agentId=${agent.id}`);
  const models = useLoaded<ProviderModels[]>('/api/models');
  const [live, setLive] = useState<Live>();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [problem, setProblem] = useState<string>();
  const end = useRef<HTMLDivElement>(null);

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
    let now: Live = { jobId, text: '', steps: [] };
    setLive(now);
    const events = new EventSource(`/api/jobs/${jobId}/events`);
    events.onmessage = ({ data }) => {
      const event = JSON.parse(data as string) as JobEvent;
      if (event.type === 'text') now = { ...now, text: now.text + event.text };
      else if (event.type === 'tool') {
        now = { ...now, steps: [...now.steps, words.used(event.action)] };
      } else if (event.type === 'error') now = { ...now, problem: event.message };
      else if (event.type === 'ended') {
        now = { ...now, status: event.status };
        events.close();
        void reload();
      }
      setLive(now);
    };
    events.onerror = () => events.close();
    return () => events.close();
    // A new status means the job moved on, and there is more to follow.
  }, [jobId, status, reload]);

  const asked = questions.waiting.length + questions.changes.length;
  const running = live !== undefined && live.status === undefined && status !== 'failed';
  const speaking = running && live.text !== '';
  useEffect(() => onSpeaking(speaking), [speaking, onSpeaking]);
  // While something is under way, look again now and then.
  useEffect(() => {
    if (!jobId || status === 'failed') return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [jobId, status, reload]);
  // A browser may give something back here, which React must not take for a clean-up.
  const toEnd = () => {
    end.current?.scrollIntoView();
  };
  useEffect(toEnd, [chat.value, live, asked]);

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
      location.reload();
    });

  const listed = models.value?.some(
    ({ pluginId, models }) =>
      pluginId === agent.model?.pluginId && models.some(({ id }) => id === agent.model?.model),
  );

  return (
    <section className="chat">
      <header>
        <Avatar agent={agent} speaking={speaking} />
        <div className="who">
          <h1>{agent.name}</h1>
          {agent.role && <p className="quiet">{agent.role}</p>}
        </div>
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
        <PastChats agentId={agent.id} chatId={chatId} chats={chats.value?.items ?? []} />
        <a
          className="button plain"
          href={`#/agent/${agent.id}`}
          aria-label={words.editAgent}
          title={words.editAgent}
        >
          <Icon name="edit" />
        </a>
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

      <div className="messages" aria-live="polite">
        {!agent.model && <p className="notice">{words.noModel(agent.name)}</p>}
        {!chatId && agent.model && (
          <div className="hello">
            <Avatar agent={agent} />
            <p>{words.hello(agent.name)}</p>
          </div>
        )}
        {chat.value?.messages.map((message) => (
          <article key={message.id} className={message.from}>
            {message.from === 'agent' && <Avatar agent={agent} />}
            <div>
              <h2>{message.from === 'user' ? words.you : agent.name}</h2>
              {message.from === 'user' ? <p>{message.text}</p> : <Reply text={message.text} />}
              {message.files?.map((id) => (
                <a key={id} className="file" href={`/api/files/${id}`}>
                  <Icon name="attach" /> {words.attached}
                </a>
              ))}
            </div>
          </article>
        ))}
        {live && (
          <article className="agent">
            <Avatar agent={agent} speaking={speaking} />
            <div>
              <h2>{agent.name}</h2>
              {live.steps.map((step, i) => (
                <p key={i} className="step">
                  {step}
                </p>
              ))}
              {live.text && <Reply text={live.text} />}
              {running && !live.text && status === 'running' && (
                <p className="quiet working">{words.thinking}</p>
              )}
              {status === 'queued' && <p className="quiet working">{words.queued}</p>}
              {status === 'waiting' && (
                <p className="quiet">
                  {asked > 0 ? words.waitingHere : <a href="#/approvals">{words.waiting}</a>}
                </p>
              )}
              {status === 'failed' && (
                <p className="notice" role="alert">
                  {live.problem ?? words.failed}{' '}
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
        <div ref={end} />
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
    </section>
  );
}
