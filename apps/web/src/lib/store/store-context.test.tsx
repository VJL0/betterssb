import { act, renderHook, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserSettings } from "@workspace/shared/types/store";
import { IndexedDbStore } from "./indexeddb-store";
import { StoreProvider, useStoreDocument } from "./store-context";

const SETTINGS: UserSettings = {
  term: "202703",
  major: "",
  startTerm: null,
  program: null,
  keyboardShortcuts: true,
  updatedAt: "2026-10-17T00:00:00.000Z",
};

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function wrapperFor(store: IndexedDbStore) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <StoreProvider store={store}>{children}</StoreProvider>;
  };
}

describe("useStoreDocument", () => {
  it("loads, saves, and follows changes made elsewhere", async () => {
    const store = new IndexedDbStore();
    const { result } = renderHook(() => useStoreDocument("settings"), {
      wrapper: wrapperFor(store),
    });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.value).toBeNull();

    await act(() => result.current.save(SETTINGS));
    expect(await store.get("settings")).toEqual(SETTINGS);

    const changed = { ...SETTINGS, term: "202736" };
    await act(() => store.set("settings", changed));
    await waitFor(() => expect(result.current.value?.term).toBe("202736"));
  });

  it("reports when the browser won't open its database", async () => {
    vi.stubGlobal("indexedDB", {
      open: () => {
        throw new Error("blocked");
      },
    });
    const { result } = renderHook(() => useStoreDocument("audit"), {
      wrapper: wrapperFor(new IndexedDbStore()),
    });
    await waitFor(() => expect(result.current.status).toBe("error"));
  });
});
