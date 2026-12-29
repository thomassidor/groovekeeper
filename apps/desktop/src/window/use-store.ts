// The window's one store, for components.
import { useSyncExternalStore } from 'react';
import { follow, type Store, type View } from './store.ts';

let store: Store | null = null;

/** A part of what the window knows. `pick` gives back what the store holds, not something made anew each time. */
export function useStore<T>(pick: (view: View) => T): T {
  store ??= follow(window.gk);
  const current = store;
  return useSyncExternalStore(current.subscribe, () => pick(current.get()));
}
