import type { Agent } from '@netro-runtime/contracts';

const tints = 6;

/** An agent's emoji, or its first letter in a colour that stays the same for that agent. */
export function Avatar({
  agent,
  speaking = false,
}: {
  agent: Pick<Agent, 'id' | 'name' | 'avatar'>;
  speaking?: boolean;
}) {
  const sum = [...agent.id].reduce((total, letter) => total + letter.charCodeAt(0), 0);
  const look = agent.avatar ? 'emoji' : `tint-${sum % tints}`;
  return (
    <span className={`avatar ${look} ${speaking ? 'speaking' : ''}`} aria-hidden="true">
      {agent.avatar || agent.name.slice(0, 1)}
    </span>
  );
}
