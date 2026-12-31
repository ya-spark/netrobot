import type { Agent } from '@netro-runtime/contracts';
import { useState } from 'react';
import { call } from './api.js';
import { Avatar } from './Avatar.js';
import { AgentCost } from './Costs.js';
import { ShareAgent } from './Packs.js';
import { AgentParts } from './Pane.js';
import { Problem, useAct } from './Screens.js';
import { Tabs } from './Tabs.js';
import { words } from './words.js';

interface Props {
  agent: Agent;
  reload(): Promise<void>;
}

function Prompt({ agent, reload }: Props) {
  const [instructions, setInstructions] = useState(agent.instructions);
  const { act, problem, done } = useAct();
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void act(async () => {
          await call(`/api/agents/${agent.id}`, 'PATCH', { instructions });
          await reload();
        });
      }}
    >
      <label>
        {words.instructions}
        <textarea
          rows={16}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </label>
      <p className="quiet">{words.promptNote}</p>
      <button type="submit">{words.save}</button>
      {done && <span role="status">{words.saved}</span>}
      <Problem text={problem} />
    </form>
  );
}

function Settings({ agent, reload }: Props) {
  const [fields, setFields] = useState({
    name: agent.name,
    role: agent.role,
    avatar: agent.avatar ?? '',
  });
  const { act, problem, done } = useAct();
  const field = (name: keyof typeof fields, label: string) => (
    <label>
      {label}
      <input
        required={name === 'name'}
        value={fields[name]}
        onChange={(event) => setFields({ ...fields, [name]: event.target.value })}
      />
    </label>
  );
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void act(async () => {
          await call(`/api/agents/${agent.id}`, 'PATCH', fields);
          await reload();
        });
      }}
    >
      <div className="fields">
        {field('name', words.agentName)}
        {field('role', words.role)}
        {field('avatar', words.avatar)}
      </div>
      <button type="submit">{words.save}</button>
      <button
        type="button"
        className="danger"
        onClick={() => {
          if (!confirm(words.confirmDelete(agent.name))) return;
          void act(async () => {
            await call(`/api/agents/${agent.id}`, 'DELETE');
            location.hash = '';
            await reload();
          });
        }}
      >
        {words.delete}
      </button>
      {done && <span role="status">{words.saved}</span>}
      <Problem text={problem} />
    </form>
  );
}

/**
 * All there is to set about one agent. Netro has fewer tabs: its name, picture and memories are
 * no choice, and its skills, memory and profile are in the menu.
 */
export function AgentPage(props: Props & { main: boolean; tab: string | undefined }) {
  const { agent, main, tab, reload } = props;
  const tabs: [string, string][] = [
    ['prompt', words.promptTab],
    ...(main ? [] : [['memories', words.memories] as [string, string]]),
    ['tools', words.toolsTab],
    ['libraries', words.libraries],
    ...(main ? [] : [['settings', words.settingsTab] as [string, string]]),
  ];
  const now = tabs.some(([id]) => id === tab) ? tab! : 'prompt';
  return (
    <section>
      <div className="titled">
        <Avatar agent={agent} />
        <h1>
          {agent.name} {main && <span className="badge">{words.mainBadge}</span>}
        </h1>
        <a className="button" href={`#/chat/${agent.id}`}>
          {words.openChat}
        </a>
      </div>
      <AgentCost agentId={agent.id} />
      <Tabs screen={`agent/${agent.id}`} tabs={tabs} now={now} />
      {/* These stay, so that what is typed is still there after a look at another tab. */}
      <div hidden={now !== 'prompt'}>
        <Prompt agent={agent} reload={reload} />
      </div>
      {!main && (
        <div hidden={now !== 'settings'}>
          <Settings agent={agent} reload={reload} />
          <ShareAgent agentId={agent.id} />
        </div>
      )}
      {(now === 'memories' || now === 'tools' || now === 'libraries') && (
        <div className="card">
          <AgentParts agent={agent} parts={[now === 'tools' ? 'gateways' : now]} reload={reload} />
        </div>
      )}
    </section>
  );
}
