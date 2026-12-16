import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { StoreDocuments, StoreKey } from "@workspace/shared/types/store";
import { IndexedDbStore } from "./indexeddb-store";

const StoreContext = createContext<IndexedDbStore | null>(null);

interface StoreProviderProps {
  children: ReactNode;
  /** Replaced in tests. */
  store?: IndexedDbStore;
}

/** The local-first store, in this browser's IndexedDB. */
export function StoreProvider({ children, store }: StoreProviderProps) {
  // IndexedDbStore opens the database on first use, so this is safe to prerender.
  const [current] = useState(() => store ?? new IndexedDbStore());
  return (
    <StoreContext.Provider value={current}>{children}</StoreContext.Provider>
  );
}

export function useStore(): IndexedDbStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore must be used within a StoreProvider");
  return store;
}

export type DocumentStatus = "loading" | "ready" | "error";

interface StoreDocument<K extends StoreKey> {
  value: StoreDocuments[K] | null;
  status: DocumentStatus;
  save: (value: StoreDocuments[K]) => Promise<void>;
}

/** A document from the local store, kept current when it changes in another tab. */
export function useStoreDocument<K extends StoreKey>(key: K): StoreDocument<K> {
  const store = useStore();
  const [value, setValue] = useState<StoreDocuments[K] | null>(null);
  const [status, setStatus] = useState<DocumentStatus>("loading");

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      store.get(key).then(
        (doc) => {
          if (cancelled) return;
          setValue(doc);
          setStatus("ready");
        },
        () => !cancelled && setStatus("error"),
      );
    void load();
    const unsubscribe = store.subscribe((changed) => {
      if (changed === key) void load();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [store, key]);

  async function save(next: StoreDocuments[K]) {
    setValue(next);
    await store.set(key, next);
  }

  return { value, status, save };
}
