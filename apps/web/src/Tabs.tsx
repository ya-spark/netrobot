import { useEffect, useRef } from 'react';
import { words } from './words.js';

/** Links across the top of a screen. The address holds the choice, so Back works. */
export function Tabs(props: { screen: string; tabs: [id: string, label: string][]; now: string }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // On a phone the row scrolls, and the open tab may be out of sight.
    row.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [props.now]);
  return (
    <div className="tabs" role="navigation" aria-label={words.sections} ref={row}>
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
}
