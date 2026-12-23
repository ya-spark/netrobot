import { useEffect, useState } from 'react';
import { Icon } from './Icon.js';
import { words } from './words.js';

/** Copies a text, and says for a moment that it did. */
export function Copy({ text, label = words.copy }: { text: () => string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setCopied(true);
    } catch {
      // The browser did not allow it. The text can still be selected by hand.
    }
  };
  return (
    <button
      type="button"
      className="plain small"
      aria-label={copied ? words.copied : label}
      title={copied ? words.copied : label}
      onClick={() => void copy()}
    >
      <Icon name={copied ? 'tick' : 'copy'} />
    </button>
  );
}
