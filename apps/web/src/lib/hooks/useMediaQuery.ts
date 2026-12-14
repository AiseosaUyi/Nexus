'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * True while the media query matches. Server render and the first client
 * render return `false` (desktop layout), then it updates after hydration,
 * so there is no hydration mismatch.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
