import { type ReactNode, useEffect, useRef } from 'react';
import { Icon } from './Icon.js';

interface Props {
  icon: Parameters<typeof Icon>[0]['name'];
  label: string;
  /** Shows only the icon. */
  compact?: boolean;
  /** A press on a button in it closes it too. */
  closes?: boolean;
  onOpen?(): void;
  children: ReactNode;
}

/** A button with a list that opens over the page and moves nothing. A press on a link closes it. */
export function Drop({ icon, label, compact = false, closes = false, onOpen, children }: Props) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const list = box.current;
      if (!list?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        // Only the list closes, and not the pane that it is in.
        event.preventDefault();
        list.querySelector('summary')?.focus();
      } else if (list.contains(event.target as Node)) return;
      list.open = false;
    };
    // Before the page's own listeners.
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', close, true);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', close, true);
    };
  }, []);
  return (
    <details
      className="past"
      ref={box}
      onToggle={(event) => {
        const details = event.currentTarget;
        if (!details.open) return;
        onOpen?.();
        // At the left edge of the page it goes to the right instead.
        const list = details.querySelector<HTMLElement>(':scope > .list')!;
        list.style.translate = '';
        const { left, right } = list.getBoundingClientRect();
        const room = (details.closest('main') ?? document.body).getBoundingClientRect();
        const over = Math.max(0, room.left + 8 - left) || Math.min(0, room.right - 8 - right);
        if (over !== 0) list.style.translate = `${over}px`;
      }}
    >
      <summary
        className={compact ? 'button plain' : 'button'}
        {...(compact && { 'aria-label': label, title: label })}
      >
        <Icon name={icon} /> {!compact && label}
      </summary>
      <div
        className="list"
        onClick={(event) => {
          if ((event.target as Element).closest(closes ? 'a, button' : 'a'))
            box.current?.removeAttribute('open');
        }}
      >
        {children}
      </div>
    </details>
  );
}
