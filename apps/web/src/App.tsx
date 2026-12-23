import type { AppState, Chat as ChatEntry, Page, Waiting } from '@netrobot/contracts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { call, useLoaded } from './api.js';
import { Approvals } from './Approvals.js';
import { Permissions } from './Permissions.js';
import { Schedules } from './Schedules.js';
import { SkillsScreen } from './Skills.js';
import { Changes } from './Changes.js';
import { Chat } from './Chat.js';
import { money } from './Costs.js';
import { Logo } from './Logo.js';
import { MemoryScreen } from './Memory.js';
import { ActivityScreen, AgentForm, notifying, Plugins, Settings } from './Screens.js';
import { Setup } from './SignIn.js';
import { words } from './words.js';

/** The part of the address after "#", which says which screen to show. */
function useRoute(): string[] {
  const hash = useSyncExternalStore(
    (changed) => {
      addEventListener('hashchange', changed);
      return () => removeEventListener('hashchange', changed);
    },
    () => location.hash,
  );
  return hash.replace(/^#\/?/, '').split('/');
}

export function App() {
  const [screen, first, second] = useRoute();
  const state = useLoaded<AppState>('/api/state', 5000);
  const waiting = useLoaded<Waiting[]>('/api/approvals', 3000);
  const [open, setOpen] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const onSpeaking = useCallback((value: boolean) => setSpeaking(value), []);

  const count = waiting.value?.length ?? 0;
  const before = useRef(count);
  useEffect(() => {
    if (count > before.current && document.hidden && notifying()) {
      // Nothing private is put in a notification.
      new Notification(words.name, { body: words.notifyApproval });
    }
    before.current = count;
  }, [count]);
  useEffect(() => setOpen(false), [screen, first, second]);

  if (!state.value) {
    return <p className="center">{state.problem ?? words.loading}</p>;
  }
  const { agents, paused, nearCap, setup, mainMissing } = state.value;
  if (setup) {
    // After setup the chat opens on the hello that was just written.
    const done = async () => {
      const [first] = agents;
      if (first) {
        const { items } = await call<Page<ChatEntry>>(`/api/chats?agentId=${first.id}`);
        if (items[0]) location.hash = `/chat/${first.id}/${items[0].id}`;
      }
      await state.reload();
    };
    return <Setup done={done} />;
  }
  const chatting = !screen || screen === 'chat';
  const current = agents.find(({ id }) => id === first) ?? agents[0];
  const link = (to: string, label: string) => (
    <a href={`#/${to}`} aria-current={screen === to ? 'page' : undefined}>
      {label}
    </a>
  );

  return (
    <div className="app">
      <button type="button" className="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {words.menu}
      </button>
      <nav className={open ? 'open' : ''}>
        <p className="brand">
          <Logo /> {words.name}
        </p>
        <a href={current ? `#/chat/${current.id}` : '#/'}>+ {words.newChat}</a>
        <h2>{words.agents}</h2>
        {agents.map((agent) => (
          <a
            key={agent.id}
            href={`#/chat/${agent.id}`}
            aria-current={chatting && agent.id === current?.id ? 'page' : undefined}
          >
            <span className={`avatar ${speaking && agent.id === current?.id ? 'speaking' : ''}`}>
              {agent.avatar || agent.name.slice(0, 1)}
            </span>
            {agent.name}
          </a>
        ))}
        <a href="#/agent">+ {words.newAgent}</a>
        {mainMissing && (
          <button type="button" onClick={() => void call('/api/netro', 'POST').then(state.reload)}>
            {words.bringNetroBack}
          </button>
        )}
        <hr />
        <a href="#/approvals" aria-current={screen === 'approvals' ? 'page' : undefined}>
          {words.approvals} {count > 0 && <b>{count}</b>}
        </a>
        {link('permissions', words.permissions)}
        {link('schedules', words.schedules)}
        {link('skills', words.skills)}
        {link('memory', words.memory)}
        {link('activity', words.activity)}
        <hr />
        {link('plugins', words.plugins)}
        {link('settings', words.settings)}
        <button
          type="button"
          className="pause"
          onClick={() =>
            void call('/api/pause', 'POST', { paused: !paused }).then(() => state.reload())
          }
        >
          {paused ? words.resume : words.pause}
        </button>
        <button
          type="button"
          onClick={() => void call('/api/auth/sign-out', 'POST').then(() => location.reload())}
        >
          {words.signOut}
        </button>
      </nav>
      <main>
        {paused && <p className="notice">{words.paused}</p>}
        {state.problem && <p className="notice">{state.problem}</p>}
        {nearCap && (
          <p className="notice">
            {words.nearCap(money(nearCap.spent), money(nearCap.cap))}{' '}
            <a href="#/settings">{words.settings}</a>
          </p>
        )}
        {(chatting || screen === 'approvals') && <Changes />}
        {chatting && current && (
          <Chat
            key={`${current.id}/${second ?? ''}`}
            agent={current}
            chatId={second}
            onSpeaking={onSpeaking}
          />
        )}
        {screen === 'approvals' && <Approvals waiting={waiting.value ?? []} agents={agents} />}
        {screen === 'permissions' && (
          <Permissions agents={agents} {...(first && { ruleId: first })} />
        )}
        {screen === 'skills' && <SkillsScreen agents={agents} reload={state.reload} />}
        {screen === 'schedules' && <Schedules agents={agents} />}
        {screen === 'activity' && <ActivityScreen agents={agents} />}
        {screen === 'memory' && <MemoryScreen />}
        {screen === 'plugins' && <Plugins />}
        {screen === 'settings' && <Settings agents={agents} />}
        {screen === 'agent' && (
          <AgentForm
            key={first ?? 'new'}
            {...(first && { agent: agents.find(({ id }) => id === first)! })}
            reload={state.reload}
          />
        )}
      </main>
    </div>
  );
}
