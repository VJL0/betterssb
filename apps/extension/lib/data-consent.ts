/**
 * The student's agreement to the popup's data disclosure, which the Chrome
 * Web Store's User Data Policy requires in the extension's own UI before any
 * user data is handled. Until it's given, the background answers nothing that
 * uses a Temple sign-in or the BetterSSB API, and the Banner overlay stays off.
 */
import * as storage from "./extension-local-storage";

export const DATA_CONSENT_KEY = "betterssb:dataConsent";

export const DATA_CONSENT_REQUIRED =
  "Open the BetterSSB extension and agree to how it uses your data first.";

export async function hasDataConsent(): Promise<boolean> {
  return (await storage.get(DATA_CONSENT_KEY)) === true;
}

export async function grantDataConsent(): Promise<void> {
  await storage.set(DATA_CONSENT_KEY, true);
}

/** Carries forward consent recorded as a timestamp by earlier versions. */
export async function migrateDataConsent(): Promise<void> {
  if (typeof (await storage.get(DATA_CONSENT_KEY)) === "string") {
    await grantDataConsent();
  }
}
