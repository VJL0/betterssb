import { isRecord } from "@workspace/shared/lib/guards";
import { BANNER_ORIGIN, BANNER_REGISTRATION_URL } from "@/lib/temple-urls";

/**
 * In session storage: the service worker stops during a sign-in that waits
 * on Duo, and the tab is gone once Chrome closes anyway.
 */
const SIGN_IN_TAB_KEY = "betterssb:bannerSignInTab";

/** A Banner tab the extension opened for signing in, and the tab to go back to. */
interface SignInTab {
  tabId: number;
  openerTabId: number | null;
}

function isSignInTab(value: unknown): value is SignInTab {
  return (
    isRecord(value) &&
    typeof value.tabId === "number" &&
    (value.openerTabId === null || typeof value.openerTabId === "number")
  );
}

async function getSignInTab(): Promise<SignInTab | null> {
  const stored = await browser.storage.session.get(SIGN_IN_TAB_KEY);
  const value: unknown = stored[SIGN_IN_TAB_KEY];
  return isSignInTab(value) ? value : null;
}

async function focusedTabId(): Promise<number | null> {
  const [tab] = await browser.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  return tab?.id ?? null;
}

/**
 * Opens Banner's sign-in in a new tab that `closeSignedInTab` closes once the
 * student is signed in. `openerTabId` is the tab to return to: the website's,
 * or the tab in front when the popup asked.
 */
export async function openBannerSignInTab(openerTabId?: number): Promise<void> {
  const opener = openerTabId ?? (await focusedTabId());
  const tab = await browser.tabs.create({
    url: BANNER_REGISTRATION_URL,
    ...(opener === null ? {} : { openerTabId: opener }),
  });
  if (tab.id == null) return;
  const signInTab: SignInTab = { tabId: tab.id, openerTabId: opener };
  await browser.storage.session.set({ [SIGN_IN_TAB_KEY]: signInTab });
}

/** True for a page on Banner's own site, where sign-in lands the student. */
export function isBannerPage(url: string | undefined): boolean {
  return URL.parse(url ?? "")?.origin === BANNER_ORIGIN;
}

/**
 * Closes the sign-in tab once it has loaded a Banner page signed in, and
 * brings back the tab that opened it. Any other tab is left alone, and a
 * tab still on Temple's sign-in stays open.
 */
export async function closeSignedInTab(
  tabId: number,
  isSignedIn: () => Promise<boolean>,
): Promise<void> {
  const signInTab = await getSignInTab();
  if (signInTab?.tabId !== tabId || !(await isSignedIn())) return;

  await browser.storage.session.remove(SIGN_IN_TAB_KEY);
  await browser.tabs.remove(tabId);
  if (signInTab.openerTabId !== null) {
    await browser.tabs
      .update(signInTab.openerTabId, { active: true })
      // The student closed it while signing in.
      .catch(() => undefined);
  }
}

/** Stops tracking the sign-in tab when the student closes it themselves. */
export async function forgetSignInTab(tabId: number): Promise<void> {
  if ((await getSignInTab())?.tabId === tabId) {
    await browser.storage.session.remove(SIGN_IN_TAB_KEY);
  }
}
