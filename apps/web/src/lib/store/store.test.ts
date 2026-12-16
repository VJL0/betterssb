import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TermPlan, UserSettings } from "@workspace/shared/types/store";
import { installFakeBridge } from "../../test/fake-bridge";
import { getBannerConnection } from "../extension";
import { IndexedDbStore } from "./indexeddb-store";

const SETTINGS: UserSettings = {
  term: "202703",
  major: "",
  startTerm: null,
  program: null,
  keyboardShortcuts: true,
  updatedAt: "2026-10-17T00:00:00.000Z",
};

function plan(crns: string[], updatedAt: string): TermPlan {
  return {
    term: "202703",
    termDescription: "2027 Spring",
    sections: crns.map((crn, i) => ({
      crn,
      courseId: `CIS${crn}`,
      courseCode: `CIS ${crn}`,
      section: "001",
      title: "",
      credits: 3,
      scheduleType: "Lecture",
      instructor: "TBA",
      meetings: [],
      addedAt: `2026-10-0${i + 1}`,
    })),
    courses: [],
    colorOrder: {},
    updatedAt,
  };
}

beforeEach(() => {
  // A fresh, empty IndexedDB for every test.
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("IndexedDbStore", () => {
  it("saves, reads, lists and deletes documents", async () => {
    const store = new IndexedDbStore();
    expect(await store.get("settings")).toBeNull();
    await store.set("settings", SETTINGS);
    await store.set("plan:202703", plan(["1"], "2026-10-01"));
    expect(await store.get("settings")).toEqual(SETTINGS);
    expect((await store.keys()).sort()).toEqual(["plan:202703", "settings"]);
    await store.delete("settings");
    expect(await store.keys()).toEqual(["plan:202703"]);
  });

  it("tells subscribers which document changed", async () => {
    const store = new IndexedDbStore();
    const changed: string[] = [];
    const unsubscribe = store.subscribe((key) => changed.push(key));
    await store.set("audit", { audit: {} as never, storedAt: "2026-10-12" });
    await store.delete("audit");
    unsubscribe();
    await store.set("settings", SETTINGS);
    expect(changed).toEqual(["audit", "audit"]);
  });
});

describe("getBannerConnection", () => {
  it("is not connected without the extension", async () => {
    await expect(getBannerConnection()).resolves.toBe("not-connected");
  });

  it("asks the extension when it's installed", async () => {
    const bridge = installFakeBridge({ banner: "signed-out" });
    await expect(getBannerConnection()).resolves.toBe("signed-out");
    bridge.uninstall();
  });
});
