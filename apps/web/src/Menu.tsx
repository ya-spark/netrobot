import type { Agent } from '@netro-runtime/contracts';
import type { Unseen } from '@netrobot/api';
import { useState } from 'react';
import { call } from './api.js';
import { Avatar } from './Avatar.js';
import { Icon } from './Icon.js';
import { Logo } from './Logo.js';
import { words } from './words.js';

interface Props {
  agents: Agent[];
  /** The agent whose chat is open or was last. */
  current: Agent | undefined;
  /** The first part of the address, and what follows it. */
  screen: string | undefined;
  /** How many approvals wait. */
  count: number;
  /** How many chats with Netro Code wait for an answer. */
  codeAsks: number;
  /** What ended while the person was looking at something else. */
  unseen: Unseen;
  speaking: boolean;
  paused: boolean;
  main: Agent | undefined;
  /** The agents at work right now. */
  working: string[];
  reload(): Promise<void>;
}

/** The menu. It can shrink to its icons, and on a phone it opens over the screen. */
export function Menu(props: Props) {
  const {
    agents,
    current,
    screen,
    count,
    codeAsks,
    unseen,
    speaking,
    paused,
    main,
    working,
    reload,
  } = props;
  const [open, setOpen] = useState(false);
  const [small, setSmall] = useState(() => localStorage.getItem('menu') === 'small');
  const chatting = !screen || screen === 'chat';

  const resize = () => {
    localStorage.setItem('menu', small ? 'full' : 'small');
    setSmall(!small);
  };
  const link = (
    to: string,
    label: string,
    { waits = 0, bad = false, icon = to as Parameters<typeof Icon>[0]['name'] } = {},
  ) => (
    <a
      href={`#/${to}`}
      title={label}
      aria-current={screen === to || (to === 'schedules' && screen === 'run') ? 'page' : undefined}
    >
      <Icon name={icon} />
      <span className="name">{label}</span>
      {waits > 0 && <b className={bad ? 'count bad' : 'count'}>{waits}</b>}
    </a>
  );
  const person = (agent: Agent) => {
    const busy = working.includes(agent.id) || (speaking && agent.id === current?.id);
    return (
      <a
        key={agent.id}
        href={`#/chat/${agent.id}`}
        title={busy ? words.atWork(agent.name) : agent.name}
        aria-current={chatting && agent.id === current?.id ? 'page' : undefined}
      >
        <Avatar agent={agent} speaking={busy} />
        <span className="name">{agent.name}</span>
        {agent === main && <span className="badge">{words.mainBadge}</span>}
        {unseen.chats.some(({ agentId }) => agentId === agent.id) && (
          <span
            className="new-dot"
            role="img"
            aria-label={words.newAnswer}
            title={words.newAnswer}
          />
        )}
      </a>
    );
  };

  return (
    <>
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
          <a href="#/approvals" onClick={() => setOpen(false)}>
            {words.approvals} <b className="count">{count}</b>
          </a>
        )}
      </div>
      <nav
        className={`${open ? 'open' : ''} ${small ? 'small' : ''}`}
        // Any link closes it on a phone, also the one of the screen that is already shown.
        onClick={(event) => {
          if ((event.target as Element).closest('a')) setOpen(false);
        }}
      >
        <div className="head">
          <span className="brand">
            <Logo /> <span className="name">{words.name}</span>
          </span>
          <button
            type="button"
            className="plain"
            aria-label={small ? words.widerMenu : words.smallerMenu}
            title={small ? words.widerMenu : words.smallerMenu}
            onClick={resize}
          >
            <Icon name="sidebar" />
          </button>
        </div>

        <div className="places">
          {main && (
            <>
              <div className="with-new">
                {person(main)}
                <a
                  className="add"
                  href={`#/chat/${main.id}`}
                  aria-label={words.newChat}
                  title={words.newChat}
                >
                  <Icon name="compose" />
                </a>
              </div>
              <div className="own">
                {link('skills', words.skills)}
                {link('profile', words.profile)}
              </div>
            </>
          )}
          <div className="group">
            <h2>{words.agents}</h2>
            <a
              className="add"
              href="#/new-agent"
              aria-label={words.newAgent}
              title={words.newAgent}
              aria-current={screen === 'new-agent' ? 'page' : undefined}
            >
              <Icon name="plus" />
            </a>
          </div>
          {agents.filter((agent) => agent !== main).map(person)}
          <h2>{words.work}</h2>
          {link('approvals', words.approvals, { waits: count })}
          {link('workflows', words.workflows)}
          {link('artefacts', words.artefacts, { icon: 'document' })}
          {link('schedules', words.schedules, { waits: unseen.runs, bad: unseen.failed > 0 })}
          {link('code', words.code, { waits: codeAsks })}
          {link('activity', words.activity)}
          <h2>{words.setUp}</h2>
          {link('permissions', words.permissions)}
          {link('libraries', words.libraries)}
          {link('memories', words.memories, { icon: 'memory' })}
          {link('gateways', words.gateways)}
          {link('plugins', words.plugins)}
        </div>

        {/* Only icons, each with its name as a tip above it. */}
        <div className="foot">
          <button
            type="button"
            className={paused ? 'plain paused' : 'plain'}
            onClick={() => void call('/api/pause', 'POST', { paused: !paused }).then(reload)}
          >
            <Icon name={paused ? 'play' : 'pause'} />
            <span className="tip">{paused ? words.resume : words.pause}</span>
          </button>
          <a href="#/settings" aria-current={screen === 'settings' ? 'page' : undefined}>
            <Icon name="settings" />
            <span className="tip">{words.settings}</span>
          </a>
          <button
            type="button"
            className="plain"
            onClick={() => void call('/api/auth/sign-out', 'POST').then(() => location.reload())}
          >
            <Icon name="signOut" />
            <span className="tip">{words.signOut}</span>
          </button>
        </div>
      </nav>
    </>
  );
}
