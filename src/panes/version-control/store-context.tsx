import { createContext, useContext, useState, type ReactNode } from 'react'
import { useStore as useZustandStore } from 'zustand'
import {
  createVersionControlStore,
  type VersionControlStore,
  type VersionControlStoreApi,
} from './store'

const VersionControlStoreContext = createContext<VersionControlStoreApi | null>(null)

/** Provides the store owned by one version-control pane instance. */
export function VersionControlStoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createVersionControlStore)
  return (
    <VersionControlStoreContext.Provider value={store}>
      {children}
    </VersionControlStoreContext.Provider>
  )
}

/** The store of the pane currently rendering — never another pane's. */
export function useStoreApi(): VersionControlStoreApi {
  const store = useContext(VersionControlStoreContext)
  if (!store) {
    throw new Error('version-control pane rendered outside VersionControlStoreProvider')
  }
  return store
}

export function useStore<T = VersionControlStore>(
  selector?: (state: VersionControlStore) => T,
): T {
  return useZustandStore(useStoreApi(), selector ?? ((state) => state as unknown as T))
}
