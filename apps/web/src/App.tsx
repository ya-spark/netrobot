import type { Chat as ChatEntry, Page, Asked, Waiting } from '@netro-runtime/contracts';
import type { AppState, PendingChange } from '@netrobot/api';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { call, useLoaded } from './api.js';
import { Approvals } from './Approvals.js';
import { Permissions } from './Permissions.js';
import { Schedules } from './Schedules.js';
import { SkillsScreen } from './Skills.js';
import { CodeScreen } from './Code.js';
import { Chat } from './Chat.js';
import { GatewaysScreen } from './Connections.js';
import { money } from './Costs.js';
import { Libraries } from './Libraries.js';
import { MemoryScreen } from './Memory.js';
import { Menu } from './Menu.js';
import { ProfileScreen } from './Profile.js';
import { ActivityScreen, AgentForm, notifying, Plugins, Settings } from './Screens.js';
import { Setup } from './SignIn.js';
import { Tasks } from './Tasks.js';
import { words } from './words.js';
import { Workflows } from './Workflows.js';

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
  const [speaking, setSpeaking] = useState(false);
  const onSpeaking = useCallback((value: boolean) => setSpeaking(value), []);

  const changes = useLoaded<PendingChange[]>('/api/changes', 3000);
  const asked = useLoaded<Asked[]>('/api/questions', 3000);
  const count =
    (waiting.value?.length ?? 0) + (changes.value?.length ?? 0) + (asked.value?.length ?? 0);
  const before = useRef(count);
  useEffect(() => {
    if (count > before.current && document.hidden && notifying()) {
      // Nothing private is put in a notification.
      new Notification(words.name, { body: words.notifyApproval });
    }
    before.current = count;
  }, [count]);

  if (!state.value) {
    return <p className="center">{state.problem ?? words.loading}</p>;
  }
  const { agents, paused, nearCap, setup, mainMissing, intro, codeAsks } = state.value;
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
  const questions = {
    waiting: waiting.value ?? [],
    changes: changes.value ?? [],
    asked: asked.value ?? [],
    agents,
    answered: async () => {
      await Promise.all([waiting.reload(), changes.reload(), asked.reload(), state.reload()]);
    },
  };
  const chatting = !screen || screen === 'chat';
  const current = agents.find(({ id }) => id === first) ?? agents[0];

  return (
    <div className="app">
      <Menu
        agents={agents}
        current={current}
        screen={screen}
        detail={first}
        count={count}
        codeAsks={codeAsks}
        speaking={speaking}
        paused={paused}
        mainMissing={mainMissing}
        reload={state.reload}
      />
      <main>
        {paused && <p className="notice">{words.paused}</p>}
        {state.problem && <p className="notice">{state.problem}</p>}
        {nearCap && (
          <p className="notice">
            {words.nearCap(money(nearCap.spent), money(nearCap.cap))}{' '}
            <a href="#/settings/costs">{words.settings}</a>
          </p>
        )}
        {chatting && current && (
          <Chat
            key={`${current.id}/${second ?? ''}`}
            agent={current}
            chatId={second}
            onSpeaking={onSpeaking}
            questions={{
              ...questions,
              waiting: questions.waiting.filter(({ chatId }) => chatId && chatId === second),
              changes: questions.changes.filter(({ chatId }) => chatId && chatId === second),
              asked: questions.asked.filter(({ chatId }) => chatId && chatId === second),
            }}
            main={!mainMissing && current.id === agents[0]?.id}
            intro={intro}
            reloadState={state.reload}
          />
        )}
        {screen === 'approvals' && <Approvals {...questions} />}
        {screen === 'permissions' && (
          <Permissions agents={agents} {...(first && { ruleId: first })} />
        )}
        {screen === 'libraries' && <Libraries agents={agents} />}
        {screen === 'skills' && <SkillsScreen agents={agents} reload={state.reload} />}
        {screen === 'tasks' && <Tasks agents={agents} />}
        {screen === 'workflows' && <Workflows agents={agents} />}
        {screen === 'schedules' && <Schedules agents={agents} />}
        {screen === 'code' && (
          <CodeScreen folder={first} chatId={second} reloadState={state.reload} />
        )}
        {screen === 'activity' && <ActivityScreen agents={agents} />}
        {screen === 'memory' && <MemoryScreen agents={agents} tab={first} />}
        {screen === 'profile' && <ProfileScreen reload={state.reload} />}
        {screen === 'gateways' && <GatewaysScreen agents={agents} ended={first} />}
        {screen === 'plugins' && <Plugins agents={agents} tab={first} />}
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
