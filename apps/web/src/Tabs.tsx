import { words } from './words.js';

/** Links across the top of a screen. The address holds the choice, so Back works. */
export const Tabs = (props: {
  screen: string;
  tabs: [id: string, label: string][];
  now: string;
}) => (
  <div className="tabs" role="navigation" aria-label={words.sections}>
    {props.tabs.map(([id, label]) => (
      <a
        key={id}
        href={`#/${props.screen}/${id}`}
        aria-current={id === props.now ? 'page' : undefined}
      >
        {label}
      </a>
    ))}
  </div>
);
