import type { Chat as ChatEntry, Page, Asked, Waiting } from '@netro-runtime/contracts';
import type { AppState, PendingChange } from '@netrobot/api';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { call, useLoaded } from './api.js';
import { AgentPage } from './AgentPage.js';
import { Artefacts } from './Artefacts.js';
import { Approvals } from './Approvals.js';
import { MainId } from './Avatar.js';
import { Permissions } from './Permissions.js';
import { RunScreen, Schedules } from './Schedules.js';
import { SkillsScreen } from './Skills.js';
import { CodeScreen } from './Code.js';
import { Chat } from './Chat.js';
import { GatewaysScreen } from './Connections.js';
import { money } from './Costs.js';
import { Libraries } from './Libraries.js';
import { MemoriesScreen } from './Memory.js';
import { Menu } from './Menu.js';
import { ProfileScreen } from './Profile.js';
import { NewAgent, Unfinished } from './NewAgent.js';
import { ActivityScreen, notifying, Plugins, Settings } from './Screens.js';
import { Setup } from './SignIn.js';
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
  const route = useRoute();
  const [screen, first, second] = route;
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
  const { agents, paused, nearCap, setup, mainId, working, intro, codeAsks, unseen } = state.value;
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
  // An answer that is in sight is no news.
  const openChat = chatting && !document.hidden ? second : undefined;
  const current = agents.find(({ id }) => id === first) ?? agents[0];
  const main = agents.find(({ id }) => id === mainId);
  const opened = agents.find(({ id }) => id === first);

  return (
    <MainId value={mainId}>
      <div className="app">
        <Menu
          agents={agents}
          current={current}
          screen={screen}
          count={count}
          codeAsks={codeAsks}
          unseen={{ ...unseen, chats: unseen.chats.filter((one) => one.chatId !== openChat) }}
          speaking={speaking}
          paused={paused}
          main={main}
          working={working}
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
          {screen !== 'new-agent' && <Unfinished />}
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
              main={current === main}
              intro={intro}
              reloadState={state.reload}
              unseen={unseen}
            />
          )}
          {screen === 'approvals' && <Approvals {...questions} />}
          {screen === 'permissions' && (
            <Permissions agents={agents} {...(first && { ruleId: first })} />
          )}
          {screen === 'libraries' && (
            <Libraries agents={agents} path={route.slice(1).filter(Boolean)} />
          )}
          {screen === 'skills' && main && <SkillsScreen main={main} reload={state.reload} />}
          {screen === 'workflows' && (
            <Workflows agents={agents} path={route.slice(1).filter(Boolean)} />
          )}
          {screen === 'artefacts' && <Artefacts path={route.slice(1).filter(Boolean)} />}
          {screen === 'schedules' && (
            <Schedules agents={agents} id={first} tab={second} reloadState={state.reload} />
          )}
          {screen === 'run' && first && (
            <RunScreen key={first} id={first} agents={agents} reloadState={state.reload} />
          )}
          {screen === 'code' && (
            <CodeScreen folder={first} chatId={second} reloadState={state.reload} />
          )}
          {screen === 'activity' && <ActivityScreen agents={agents} />}
          {screen === 'memories' && (
            <MemoriesScreen
              agents={agents}
              mainId={mainId}
              path={route.slice(1).filter(Boolean)}
              reload={state.reload}
            />
          )}
          {/* What Netro remembers had a page of its own once. */}
          {(screen === 'profile' || screen === 'memory') && (
            <ProfileScreen tab={screen === 'memory' ? 'netro' : first} />
          )}
          {screen === 'gateways' && (
            <GatewaysScreen agents={agents} path={route.slice(1).filter(Boolean)} />
          )}
          {screen === 'plugins' && <Plugins agents={agents} tab={first} />}
          {screen === 'settings' && <Settings agents={agents} tab={first} />}
          {screen === 'agent' && opened && (
            <AgentPage
              key={opened.id}
              agent={opened}
              main={opened === main}
              tab={second}
              reload={state.reload}
            />
          )}
          {screen === 'new-agent' && (
            <NewAgent path={route.slice(1).filter(Boolean)} mainId={mainId} reload={state.reload} />
          )}
        </main>
      </div>
    </MainId>
  );
}
