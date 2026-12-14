/** Media queries as React state: narrow layout and the device's colour scheme. */
import { useSyncExternalStore } from 'react';
import { NARROW_QUERY } from './utils.ts';

export function useMedia(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

export const useNarrow = () => useMedia(NARROW_QUERY);
