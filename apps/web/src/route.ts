import { useSyncExternalStore } from 'react';

/** The part of the address after "#", which says which screen to show. */
export function useRoute(): string[] {
  const hash = useSyncExternalStore(
    (changed) => {
      addEventListener('hashchange', changed);
      return () => removeEventListener('hashchange', changed);
    },
    () => location.hash,
    () => '',
  );
  return hash.replace(/^#\/?/, '').split('/');
}
