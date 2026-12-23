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
}

export function Chat({ agent, chatId, onSpeaking }: Props) {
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

  const running = live !== undefined && live.status === undefined && status !== 'failed';
  const speaking = running && live.text !== '';
  useEffect(() => onSpeaking(speaking), [speaking, onSpeaking]);
  // While something is under way, look again now and then.
  useEffect(() => {
    if (!jobId || status === 'failed') return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [jobId, status, reload]);
  useEffect(() => {
    // A browser may give something back here, which React must not take for a clean-up.
    end.current?.scrollIntoView();
  }, [chat.value, live]);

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

  return (
    <section className="chat">
      <header>
        <h1>{agent.name}</h1>
        <label>
          {words.model}
          <select
            value={agent.model ? `${agent.model.pluginId}/${agent.model.model}` : ''}
            onChange={(event) => void choose(event.target.value)}
          >
            <option value="" disabled>
              {words.chooseModel}
            </option>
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
        </label>
        <details>
          <summary>{words.pastChats}</summary>
          <ul>
            {chats.value?.items.map((item) => (
              <li key={item.id}>
                <a href={`#/chat/${agent.id}/${item.id}`}>{item.title}</a>
              </li>
            ))}
          </ul>
        </details>
        <a href={`#/agent/${agent.id}`}>{words.editAgent}</a>
        {chatId && (
          <button
            type="button"
            onClick={() => {
              if (!confirm(words.confirmDeleteChat)) return;
              void call(`/api/chats/${chatId}`, 'DELETE').then(() => {
                location.hash = `#/chat/${agent.id}`;
                void chats.reload();
              });
            }}
          >
            {words.deleteChat}
          </button>
        )}
      </header>

      <div className="messages" aria-live="polite">
        {!agent.model && <p className="notice">{words.noModel(agent.name)}</p>}
        {!chatId && agent.model && <p className="quiet">{words.hello(agent.name)}</p>}
        {chat.value?.messages.map((message) => (
          <article key={message.id} className={message.from}>
            <h2>{message.from === 'user' ? words.you : agent.name}</h2>
            <p>{message.text}</p>
            {message.files?.map((id) => (
              <a key={id} href={`/api/files/${id}`}>
                {words.attached}
              </a>
            ))}
          </article>
        ))}
        {live && (
          <article className="agent">
            <h2>{agent.name}</h2>
            {live.steps.map((step, i) => (
              <p key={i} className="quiet">
                {step}
              </p>
            ))}
            {live.text && <p>{live.text}</p>}
            {running && !live.text && status === 'running' && (
              <p className="quiet">{words.thinking}</p>
            )}
            {status === 'queued' && <p className="quiet">{words.queued}</p>}
            {status === 'waiting' && (
              <p className="notice">
                <a href="#/approvals">{words.waiting}</a>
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
          </article>
        )}
        <div ref={end} />
      </div>

      {(problem ?? chat.problem) && (
        <p className="notice" role="alert">
          {problem ?? chat.problem}
        </p>
      )}
      <form onSubmit={(event) => void send(event)}>
        {files.map((file) => (
          <button
            key={file.id}
            type="button"
            aria-label={words.remove(file.name)}
            onClick={() => setFiles(files.filter(({ id }) => id !== file.id))}
          >
            {file.name} ✕
          </button>
        ))}
        <textarea
          aria-label={words.typeHere(agent.name)}
          placeholder={words.typeHere(agent.name)}
          rows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <label className="attach">
          {words.attach}
          <input
            type="file"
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
        <button type="submit" disabled={!text.trim() || !agent.model}>
          {words.send}
        </button>
      </form>
    </section>
  );
}
