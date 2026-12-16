import type { StoreKey, UserSettings } from "../types/store";

const PLAN_KEY_PREFIX = "plan:";
const SINGLE_KEYS: ReadonlySet<string> = new Set([
  "settings",
  "audit",
  "transcript",
  "advisorThreads",
  "planPreferences",
]);
const TERM_CODE = /^\d{6}$/;

/** Settings before the student has saved any. */
export const DEFAULT_SETTINGS: Omit<UserSettings, "updatedAt"> = {
  term: null,
  major: "",
  startTerm: null,
  program: null,
  keyboardShortcuts: true,
};

/** The saved settings, or the defaults before the student has saved any. */
export function settingsOrDefaults(saved: UserSettings | null): UserSettings {
  return saved ?? { ...DEFAULT_SETTINGS, updatedAt: "" };
}

export function planKey(term: string): `plan:${string}` {
  return `${PLAN_KEY_PREFIX}${term}`;
}

export function isPlanKey(key: string): key is `plan:${string}` {
  return (
    key.startsWith(PLAN_KEY_PREFIX) &&
    TERM_CODE.test(key.slice(PLAN_KEY_PREFIX.length))
  );
}

export function isStoreKey(key: unknown): key is StoreKey {
  if (typeof key !== "string") return false;
  return SINGLE_KEYS.has(key) || isPlanKey(key);
}
