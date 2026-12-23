import type { AppState, Chat as ChatEntry, Page, Waiting } from '@netrobot/contracts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { call, useLoaded } from './api.js';
import { Approvals } from './Approvals.js';
import { Permissions } from './Permissions.js';
import { Schedules } from './Schedules.js';
import { SkillsScreen } from './Skills.js';
import { Avatar } from './Avatar.js';
import { Changes } from './Changes.js';
import { Chat } from './Chat.js';
import { GatewaysScreen } from './Connections.js';
import { money } from './Costs.js';
import { Icon } from './Icon.js';
import { Libraries } from './Libraries.js';
import { Logo } from './Logo.js';
import { MemoryScreen } from './Memory.js';
import { ProfileScreen } from './Profile.js';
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
  const { agents, paused, nearCap, setup, mainMissing, intro } = state.value;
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
  // The address may already be the one that is pressed, and then nothing else closes the menu.
  const close = () => setOpen(false);
  const chatting = !screen || screen === 'chat';
  const current = agents.find(({ id }) => id === first) ?? agents[0];
  const link = (to: Parameters<typeof Icon>[0]['name'], label: string, waits = 0) => (
    <a href={`#/${to}`} aria-current={screen === to ? 'page' : undefined}>
      <Icon name={to} />
      {label}
      {waits > 0 && <b className="count">{waits}</b>}
    </a>
  );

  return (
    <div className="app">
      <div className="bar">
        <button
          type="button"
          className="plain"
          aria-label={words.menu}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name={open ? 'close' : 'menu'} />
        </button>
        <span className="brand">
          <Logo /> {words.name}
        </span>
        {count > 0 && (
          <a href="#/approvals">
            {words.approvals} <b className="count">{count}</b>
          </a>
        )}
      </div>
      <nav className={open ? 'open' : ''}>
        <p className="brand">
          <Logo /> {words.name}
        </p>
        <a className="new" href={current ? `#/chat/${current.id}` : '#/'} onClick={close}>
          <Icon name="plus" /> {words.newChat}
        </a>
        <h2>{words.agents}</h2>
        {agents.map((agent) => (
          <a
            key={agent.id}
            href={`#/chat/${agent.id}`}
            aria-current={chatting && agent.id === current?.id ? 'page' : undefined}
            onClick={close}
          >
            <Avatar agent={agent} speaking={speaking && agent.id === current?.id} />
            <span className="name">{agent.name}</span>
          </a>
        ))}
        <a
          className="quiet"
          href="#/agent"
          aria-current={screen === 'agent' && !first ? 'page' : undefined}
        >
          <Icon name="plus" /> {words.newAgent}
        </a>
        {mainMissing && (
          <button type="button" onClick={() => void call('/api/netro', 'POST').then(state.reload)}>
            {words.bringNetroBack}
          </button>
        )}
        <h2>{words.work}</h2>
        {link('approvals', words.approvals, count)}
        {link('schedules', words.schedules)}
        {link('activity', words.activity)}
        <h2>{words.setUp}</h2>
        {link('profile', words.profile)}
        {link('permissions', words.permissions)}
        {link('libraries', words.libraries)}
        {link('skills', words.skills)}
        {link('memory', words.memory)}
        {link('gateways', words.gateways)}
        {link('plugins', words.plugins)}
        {link('settings', words.settings)}
        <div className="foot">
          <button
            type="button"
            className="plain"
            onClick={() =>
              void call('/api/pause', 'POST', { paused: !paused }).then(() => state.reload())
            }
          >
            <Icon name={paused ? 'play' : 'pause'} /> {paused ? words.resume : words.pause}
          </button>
          <button
            type="button"
            className="plain"
            onClick={() => void call('/api/auth/sign-out', 'POST').then(() => location.reload())}
          >
            <Icon name="signOut" /> {words.signOut}
          </button>
        </div>
      </nav>
      <main>
        {paused && <p className="notice">{words.paused}</p>}
        {state.problem && <p className="notice">{state.problem}</p>}
        {nearCap && (
          <p className="notice">
            {words.nearCap(money(nearCap.spent), money(nearCap.cap))}{' '}
            <a href="#/settings/costs">{words.settings}</a>
          </p>
        )}
        {(chatting || screen === 'approvals') && <Changes />}
        {chatting && current && (
          <Chat
            key={`${current.id}/${second ?? ''}`}
            agent={current}
            chatId={second}
            onSpeaking={onSpeaking}
            main={!mainMissing && current.id === agents[0]?.id}
            intro={intro}
            reloadState={state.reload}
          />
        )}
        {screen === 'approvals' && <Approvals waiting={waiting.value ?? []} agents={agents} />}
        {screen === 'permissions' && (
          <Permissions agents={agents} {...(first && { ruleId: first })} />
        )}
        {screen === 'libraries' && <Libraries agents={agents} />}
        {screen === 'skills' && <SkillsScreen agents={agents} reload={state.reload} />}
        {screen === 'schedules' && <Schedules agents={agents} />}
        {screen === 'activity' && <ActivityScreen agents={agents} />}
        {screen === 'memory' && <MemoryScreen agents={agents} tab={first} />}
        {screen === 'profile' && <ProfileScreen reload={state.reload} />}
        {screen === 'gateways' && <GatewaysScreen agents={agents} ended={first} />}
        {screen === 'plugins' && <Plugins tab={first} />}
        {screen === 'settings' && <Settings agents={agents} tab={first} />}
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
