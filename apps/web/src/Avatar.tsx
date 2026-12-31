import type { Agent } from '@netro-runtime/contracts';
import { createContext, useContext } from 'react';
import { Logo } from './Logo.js';

/** Which agent is Netro. */
export const MainId = createContext<string | undefined>(undefined);

const tints = 6;

/** NetroBot's logo for Netro. For others, an agent's emoji, or its first letter in a colour that stays the same for that agent. */
export function Avatar({
  agent,
  speaking = false,
}: {
  agent: Pick<Agent, 'id' | 'name' | 'avatar'>;
  speaking?: boolean;
}) {
  const main = agent.id === useContext(MainId);
  const sum = [...agent.id].reduce((total, letter) => total + letter.charCodeAt(0), 0);
  const look = main ? 'main' : agent.avatar ? 'emoji' : `tint-${sum % tints}`;
  return (
    <span className={`avatar ${look} ${speaking ? 'speaking' : ''}`} aria-hidden="true">
      {main ? <Logo /> : agent.avatar || agent.name.slice(0, 1)}
    </span>
  );
}
