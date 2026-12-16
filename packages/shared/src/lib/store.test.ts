import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  isStoreKey,
  planKey,
  settingsOrDefaults,
} from "./store";

describe("settingsOrDefaults", () => {
  it("keeps the saved settings", () => {
    const saved = {
      ...DEFAULT_SETTINGS,
      keyboardShortcuts: false,
      updatedAt: "",
    };
    expect(settingsOrDefaults(saved)).toBe(saved);
  });

  it("uses the defaults before anything is saved", () => {
    expect(settingsOrDefaults(null)).toEqual({
      ...DEFAULT_SETTINGS,
      updatedAt: "",
    });
  });
});

describe("isStoreKey", () => {
  it.each([
    "settings",
    "audit",
    "transcript",
    "advisorThreads",
    "planPreferences",
    "plan:202703",
  ])("accepts %s", (key) => expect(isStoreKey(key)).toBe(true));

  it.each([
    "plan:",
    "plan:2027",
    "plan:202703x",
    "requestLog",
    "betterssb:school",
    42,
    null,
  ])("rejects %s", (key) => expect(isStoreKey(key)).toBe(false));

  it("builds plan keys", () => {
    expect(planKey("202703")).toBe("plan:202703");
  });
});
