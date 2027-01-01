import type { LiveEvent } from '@netrobot/api';
import { useEffect, useRef, useState } from 'react';
import { served } from './base.js';

/**
 * Hears at once what changes in an open artefact. A window that nobody looks at does not listen,
 * and catches up when it is looked at again.
 */
export function useLive(path: string, hear: (event: LiveEvent) => void): { isLive: boolean } {
  const [isLive, setIsLive] = useState(false);
  const last = useRef(hear);
  useEffect(() => {
    last.current = hear;
  });
  useEffect(() => {
    let source: EventSource | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    const close = () => {
      clearTimeout(again);
      source?.close();
      source = undefined;
      setIsLive(false);
    };
    const open = () => {
      if (source || document.hidden) return;
      const now = new EventSource(served(path));
      source = now;
      now.onopen = () => {
        setIsLive(true);
        // Something may have changed while nobody listened.
        for (const type of ['content', 'comments', 'shares'] as const) last.current({ type });
      };
      now.onmessage = ({ data }: MessageEvent<string>) => {
        const event = JSON.parse(data) as LiveEvent;
        if (event.type === 'closed') {
          close();
          // It may only be paused.
          again = setTimeout(open, 10_000);
        }
        last.current(event);
      };
      now.onerror = () => {
        setIsLive(false);
        // The browser tries again by itself, unless the server said no.
        if (now.readyState !== EventSource.CLOSED || source !== now) return;
        source = undefined;
        again = setTimeout(open, 10_000);
      };
    };
    const look = () => (document.hidden ? close() : open());
    look();
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      close();
    };
  }, [path]);
  return { isLive };
}
